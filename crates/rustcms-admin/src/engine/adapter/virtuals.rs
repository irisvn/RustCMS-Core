//! Virtual fields in writes (ADR 0046): taken out of the input before the
//! field rules, checked once the record, its links and its rows are written
//! (against the record as written), saved after that, deleted with it.

use rustcms_core::{AppResult, ValidationErrors};
use sea_orm::DatabaseTransaction;
use serde_json::Value;

use super::{Model, ResourceAdapter};
use crate::Data;
use crate::context::Ctx;
use crate::field::Operation;
use crate::resource::Resource;
use crate::virtual_field::Checker;

/// A virtual field's value in a write: its index among the declarations.
pub(super) type VirtualValue = (usize, Value);

/// A random key of this process, for audit digests without a keyring.
fn process_key() -> &'static [u8; 32] {
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        for (i, chunk) in key.chunks_mut(16).enumerate() {
            let random = uuid::Uuid::new_v4().as_u128() ^ (i as u128);
            chunk.copy_from_slice(&random.to_le_bytes());
        }
        key
    })
}

/// Purpose of the key of virtual fields' audit digests (never another use's).
const AUDIT_PURPOSE: &str = "rustcms/admin/virtual-field-audit/v1";

/// Message of a stored value that no longer fits the record (generic: its
/// details describe stored data the user may not read).
const STALE: &str = "no longer fits this record: edit it";

impl<R: Resource> ResourceAdapter<R> {
    /// Takes the virtual fields out of `input` (before `accept_input`, which
    /// refuses undeclared keys); one the user may not write is refused as a
    /// column would be.
    pub(super) fn take_virtuals(&self, ctx: &Ctx, op: Operation, input: &mut Data) -> AppResult<Vec<VirtualValue>> {
        let mut errors = ValidationErrors::new();
        let mut out = Vec::new();
        for (index, v) in self.virtuals.iter().enumerate() {
            let Some(value) = input.remove(v.name) else { continue };
            if !v.can_write(op, ctx) {
                errors.add(v.name, "is not allowed");
                continue;
            }
            out.push((index, value));
        }
        errors.into_result()?;
        Ok(out)
    }

    /// Checks the virtual fields of a write once the record is written, with
    /// `written` (the record as stored now: hooks applied, column defaults
    /// filled in), the record as it was (`stored`, on update), and
    /// the inputs the form's conditions hide before and after the write
    /// (from `apply_conditions`: the values the user's form holds, as for
    /// every input):
    /// - each sent field not hidden by the conditions (a hidden one is dropped);
    /// - on create, a required field that is shown and not sent;
    /// - on update, a field not sent whose `DEPENDS_ON` inputs change, or that
    ///   the conditions newly show: its stored value (loaded in `txn`, under
    ///   the record's lock) is checked, and refused with one generic message.
    ///
    /// Returns the values to save and the media they refer to.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn check_virtuals(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        op: Operation,
        sent: Vec<VirtualValue>,
        written: &Data,
        stored: Option<(&Model<R>, &Data)>,
        (hidden_before, hidden): (&std::collections::BTreeSet<String>, &std::collections::BTreeSet<String>),
    ) -> AppResult<(Vec<VirtualValue>, Vec<crate::engine::repeater::MediaReference>)> {
        if self.virtuals.is_empty() {
            return Ok(Default::default());
        }
        let nodes = self.rich_nodes.get().cloned();
        let mut errors = ValidationErrors::new();
        let mut media = Vec::new();
        let mut out = Vec::new();
        let mut seen = vec![false; self.virtuals.len()];
        for (index, value) in sent {
            seen[index] = true;
            let v = &self.virtuals[index];
            if hidden.contains(v.name) {
                continue;
            }
            if v.required && value.is_null() {
                errors.add(v.name, "is required");
                continue;
            }
            let mut check = Checker::new(v.name, nodes.clone(), &v.rich_nodes);
            let value = v.handler.validate(ctx, txn, value, written, stored.map(|(m, _)| m), &mut check).await?;
            let (found, refs) = check.finish();
            if found.is_empty() {
                media.extend(refs);
                out.push((index, value));
            } else {
                for (path, messages) in found.errors {
                    for message in messages {
                        errors.add(path.clone(), message);
                    }
                }
            }
        }
        // CSV imports never carry virtual fields: `required` is not theirs (ADR 0046).
        let import = ctx.import_row.is_some();
        for (index, v) in self.virtuals.iter().enumerate() {
            // Only a user who may write the field is held to it (they could fix it).
            if seen[index] || hidden.contains(v.name) || !v.can_write(op, ctx) {
                continue;
            }
            let Some((model, record)) = stored else {
                if v.required && !import {
                    errors.add(v.name, "is required");
                }
                continue;
            };
            let changed = v.handler.depends_on().iter().any(|d| written.get(*d) != record.get(*d));
            let newly_shown = hidden_before.contains(v.name);
            if !(changed || newly_shown) {
                continue;
            }
            let value = v.handler.load(ctx, txn, model).await?;
            if v.required && value.is_null() && !import {
                errors.add(v.name, "is required");
                continue;
            }
            let mut check = Checker::new(v.name, nodes.clone(), &v.rich_nodes);
            v.handler.validate(ctx, txn, value, written, Some(model), &mut check).await?;
            let (found, refs) = check.finish();
            // Its files too: of a type and size the record's rules still accept.
            if !found.is_empty() || !crate::media::stored_media_misfits(txn, &refs).await?.is_empty() {
                errors.add(v.name, STALE);
            }
        }
        errors.into_result()?;
        Ok((out, media))
    }

    /// The audit log's view of the virtual fields `saved` (an index, and the
    /// value saved when known), as stored now (`load` in `txn`): size and a
    /// keyed digest, never the content. Compared before and after a save:
    /// unchanged values log nothing. A `load` that fails never fails the
    /// write: the value saved stands for it, else an `unloaded` mark.
    pub(super) async fn virtual_audit(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        model: &Model<R>,
        saved: &[(usize, Option<Value>)],
    ) -> AppResult<serde_json::Map<String, Value>> {
        let mut out = serde_json::Map::new();
        for (index, fallback) in saved {
            let v = &self.virtuals[*index];
            // In a savepoint: a failing statement must not abort the write's
            // transaction (PostgreSQL), which goes on.
            let point = sea_orm::TransactionTrait::begin(txn).await?;
            let loaded = v.handler.load(ctx, &point, model).await;
            if loaded.is_ok() {
                point.commit().await?;
            } else {
                point.rollback().await?;
            }
            let loaded = match loaded {
                Ok(value) => Some(value),
                Err(err) => {
                    tracing::warn!(resource = R::SLUG, field = v.name, %err, "virtual field not loaded for the audit log");
                    fallback.clone()
                }
            };
            let Some(value) = loaded else {
                out.insert(v.name.to_owned(), serde_json::json!({ "virtual": true, "unloaded": true }));
                continue;
            };
            let text = value.to_string();
            // Keyed, with a key of its own: never a plain hash a reader could look up
            // (without a keyring, a key of this process: digests still compare within
            // one write).
            let key = ctx.keyring().map_or_else(|_| *process_key(), |keyring| keyring.current().derive(AUDIT_PURPOSE));
            let digest = {
                use hmac::{KeyInit, Mac};
                let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(&key).expect("HMAC takes keys of any length");
                mac.update(text.as_bytes());
                hex::encode(&mac.finalize().into_bytes()[..16])
            };
            out.insert(
                v.name.to_owned(),
                serde_json::json!({ "virtual": true, "bytes": text.len(), "digest": digest }),
            );
        }
        Ok(out)
    }

    /// Saves the checked values, in the record's transaction.
    pub(super) async fn save_virtuals(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        model: &Model<R>,
        values: Vec<VirtualValue>,
    ) -> AppResult<()> {
        for (index, value) in values {
            self.virtuals[index].handler.save(ctx, txn, model, value).await?;
        }
        Ok(())
    }

    /// Adds the readable virtual fields' values to one record's envelope (a
    /// read, or the response after a write): each `load` in a short
    /// transaction of its own, within `budget` when given. A field that fails
    /// or runs out of time is left out and named in `unloaded`; nothing here
    /// fails the request (after a write, it has committed).
    pub(super) async fn load_virtuals(
        &self,
        ctx: &Ctx,
        model: &Model<R>,
        envelope: &mut crate::resource::Envelope,
        budget: Option<std::time::Duration>,
    ) {
        // Data only for a user who may view the record.
        if self.virtuals.is_empty() || !envelope.abilities.get(crate::policy::ability::VIEW).copied().unwrap_or(false) {
            return;
        }
        let deadline = budget.map(|b| tokio::time::Instant::now() + b);
        for v in self.virtuals.iter().filter(|v| v.can_read(ctx)) {
            let load = async {
                let txn = sea_orm::TransactionTrait::begin(&ctx.db).await?;
                let value = v.handler.load(ctx, &txn, model).await;
                // A read: nothing to keep.
                txn.rollback().await?;
                value
            };
            let loaded = match deadline {
                Some(deadline) => tokio::time::timeout_at(deadline, load)
                    .await
                    .unwrap_or_else(|_| Err(rustcms_core::AppError::internal("timed out"))),
                None => load.await,
            };
            match loaded {
                Ok(value) => {
                    envelope.data.insert(v.name.to_owned(), value);
                }
                Err(err) => {
                    tracing::warn!(resource = R::SLUG, field = v.name, %err, "virtual field not loaded");
                    envelope.unloaded.push(v.name.to_owned());
                }
            }
        }
    }

    /// Removes what the virtual fields stored, before the record's row is
    /// deleted for good.
    pub(super) async fn delete_virtuals(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        model: &Model<R>,
    ) -> AppResult<()> {
        for v in &self.virtuals {
            v.handler.delete(ctx, txn, model).await?;
        }
        Ok(())
    }
}
