use rustcms::migration::*;

/// A category's highlights (the virtual field `highlights`, ADR 0046): rows
/// only that field writes, deleted with their category.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    fn use_transaction(&self) -> Option<bool> {
        Some(true)
    }

    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        create_table(
            manager,
            Table::create()
                .table(CategoryHighlights::Table)
                .col(ColumnDef::new(CategoryHighlights::Id).integer().not_null().auto_increment().primary_key())
                .col(ColumnDef::new(CategoryHighlights::CategoryId).integer().not_null())
                .col(ColumnDef::new(CategoryHighlights::Position).integer().not_null().default(0))
                .col(ColumnDef::new(CategoryHighlights::Title).string_len(120).not_null())
                .col(ColumnDef::new(CategoryHighlights::Text).json().null())
                .col(ColumnDef::new(CategoryHighlights::Image).uuid().null())
                .foreign_key(
                    ForeignKey::create()
                        .name("category_highlights_category_id_fkey")
                        .from(CategoryHighlights::Table, CategoryHighlights::CategoryId)
                        .to(Categories::Table, Categories::Id)
                        .on_delete(ForeignKeyAction::Cascade),
                )
                .to_owned(),
        )
        .await?;
        // A category's highlights in order (PostgreSQL and SQLite index no foreign key by themselves).
        create_index(
            manager,
            CategoryHighlights::Table,
            Index::create()
                .name("category_highlights_category_id_position_idx")
                .table(CategoryHighlights::Table)
                .col(CategoryHighlights::CategoryId)
                .col(CategoryHighlights::Position)
                .to_owned(),
        )
        .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        drop_table(manager, CategoryHighlights::Table).await
    }
}

#[derive(DeriveIden)]
enum CategoryHighlights {
    Table,
    Id,
    CategoryId,
    Position,
    Title,
    Text,
    Image,
}

#[derive(DeriveIden)]
enum Categories {
    Table,
    Id,
}
