//! `category_highlights` table: a category's highlights, written only by its
//! virtual field (`admin/fields/category_highlights.rs`).

use sea_orm::entity::prelude::*;

#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "category_highlights")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i32,
    pub category_id: i32,
    pub position: i32,
    pub title: String,
    /// A short rich text document (compact toolbar).
    pub text: Option<Json>,
    /// An image of the media library.
    pub image: Option<Uuid>,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
