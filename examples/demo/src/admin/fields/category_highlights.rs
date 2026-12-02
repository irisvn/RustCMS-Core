//! A category's highlights: a virtual field drawn by the demo's React
//! extension (`registerField("demo/highlights", …)`) and stored in the
//! `category_highlights` table, inside the category's save.

// #region virtual-field
use rustcms::AppResult;
use rustcms::admin::*;
use sea_orm::prelude::Uuid;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseTransaction, EntityTrait, QueryFilter, QueryOrder,
};
use serde_json::{Value, json};

use crate::admin::resources::category_resource::CategoryResource;
use crate::models::{category, category_highlight as highlight};

/// Most highlights of a category, and the longest title.
const MAX_ITEMS: usize = 6;
const MAX_TITLE: usize = 120;

pub struct Highlights;

#[async_trait::async_trait]
impl VirtualField for Highlights {
    type Resource = CategoryResource;
    const NAME: &'static str = "highlights";
    const WIDGET: &'static str = "demo/highlights";

    /// `[{id, title, text, image}]`, in order.
    async fn load(_ctx: &Ctx, txn: &DatabaseTransaction, record: &category::Model) -> AppResult<Value> {
        let rows = highlight::Entity::find()
            .filter(highlight::Column::CategoryId.eq(record.id))
            .order_by_asc(highlight::Column::Position)
            .all(txn)
            .await?;
        Ok(Value::Array(
            rows.into_iter().map(|h| json!({"id": h.id, "title": h.title, "text": h.text, "image": h.image})).collect(),
        ))
    }

    fn initial(_ctx: &Ctx) -> Value {
        json!([])
    }

    async fn validate(
        _ctx: &Ctx,
        txn: &DatabaseTransaction,
        value: Value,
        _written: &Data,
        stored: Option<&category::Model>,
        check: &mut Checker,
    ) -> AppResult<Value> {
        let items = match value {
            Value::Null => Vec::new(),
            Value::Array(items) => items,
            _ => {
                check.error("", "is invalid");
                return Ok(Value::Null);
            }
        };
        if items.len() > MAX_ITEMS {
            // Refused before anything else: a long list is never walked.
            check.error("", format!("may not have more than {MAX_ITEMS} items"));
            return Ok(Value::Null);
        }
        // Ids are the rows of this category only (anything else is refused).
        let own: Vec<i32> = match stored {
            Some(category) => highlight::Entity::find()
                .filter(highlight::Column::CategoryId.eq(category.id))
                .all(txn)
                .await?
                .into_iter()
                .map(|h| h.id)
                .collect(),
            None => Vec::new(),
        };
        let mut out = Vec::with_capacity(items.len());
        let mut used = Vec::new();
        for (i, item) in items.iter().enumerate() {
            let id = item.get("id").filter(|id| !id.is_null());
            if let Some(id) = id {
                // A row of this category, named once.
                match id.as_i64().and_then(|id| i32::try_from(id).ok()) {
                    Some(id) if own.contains(&id) && !used.contains(&id) => used.push(id),
                    _ => check.error(&format!("{i}.id"), "is invalid"),
                }
            }
            let title = item["title"].as_str().unwrap_or_default().trim();
            if title.is_empty() {
                check.error(&format!("{i}.title"), "is required");
            } else if title.chars().count() > MAX_TITLE {
                check.error(&format!("{i}.title"), format!("may not be longer than {MAX_TITLE} characters"));
            }
            // Rich text through the core's parser; images through its media check.
            let text = check.rich_text(&format!("{i}.text"), &item["text"]).unwrap_or(Value::Null);
            let image = match item.get("image").filter(|v| !v.is_null()) {
                None => None,
                Some(v) => match v.as_str().and_then(|s| Uuid::parse_str(s).ok()) {
                    Some(image) => {
                        check.media(&format!("{i}.image"), &[image], &["image/*"], None);
                        Some(image)
                    }
                    None => {
                        check.error(&format!("{i}.image"), "is invalid");
                        None
                    }
                },
            };
            out.push(json!({"id": id, "title": title, "text": text, "image": image}));
        }
        Ok(Value::Array(out))
    }

    /// Replaces the category's highlights by `value`: rows named by id are
    /// updated, others inserted, the rest deleted.
    async fn save(_ctx: &Ctx, txn: &DatabaseTransaction, record: &category::Model, value: Value) -> AppResult<()> {
        let items = value.as_array().cloned().unwrap_or_default();
        let kept: Vec<i32> =
            items.iter().filter_map(|i| i["id"].as_i64().and_then(|id| i32::try_from(id).ok())).collect();
        highlight::Entity::delete_many()
            .filter(highlight::Column::CategoryId.eq(record.id))
            .filter(highlight::Column::Id.is_not_in(kept))
            .exec(txn)
            .await?;
        for (position, item) in items.iter().enumerate() {
            let mut row = highlight::ActiveModel {
                category_id: Set(record.id),
                position: Set(position as i32),
                title: Set(item["title"].as_str().unwrap_or_default().to_owned()),
                text: Set(item.get("text").filter(|t| !t.is_null()).cloned()),
                image: Set(item["image"].as_str().and_then(|s| Uuid::parse_str(s).ok())),
                ..Default::default()
            };
            match item["id"].as_i64().and_then(|id| i32::try_from(id).ok()) {
                Some(id) => {
                    row.id = Set(id);
                    row.update(txn).await?;
                }
                None => {
                    row.insert(txn).await?;
                }
            }
        }
        Ok(())
    }
}
// #endregion virtual-field
