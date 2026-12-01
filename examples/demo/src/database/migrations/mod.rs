//! Migrations. `rustcms make:migration <name>` adds modules here.

use rustcms::migration::{MigrationTrait, MigratorTrait};

mod m20261011_155203_create_posts_table;
mod m20261012_000001_create_categories_and_post_content;
mod m20261013_000001_add_deleted_at_to_posts;
mod m20261014_000001_add_media_to_posts;
mod m20261014_000002_add_color_to_categories;
mod m20261015_000001_add_attributes_to_posts;
mod m20261022_000001_create_tags;
mod m20261101_000001_create_integrations;
mod m20261118_000001_add_kind_to_tags;
mod m20261119_000001_add_layout_to_categories;
mod m20261124_000001_add_parent_to_tags;
mod m20261201_000001_create_category_highlights;
// rustcms:migration-mods

// #region migrator
pub struct Migrator;

impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        let mut migrations = rustcms::migration::framework();
        let app: Vec<Box<dyn MigrationTrait>> = vec![
            Box::new(m20261011_155203_create_posts_table::Migration),
            Box::new(m20261012_000001_create_categories_and_post_content::Migration),
            Box::new(m20261013_000001_add_deleted_at_to_posts::Migration),
            Box::new(m20261014_000001_add_media_to_posts::Migration),
            Box::new(m20261014_000002_add_color_to_categories::Migration),
            Box::new(m20261015_000001_add_attributes_to_posts::Migration),
            Box::new(m20261022_000001_create_tags::Migration),
            Box::new(m20261101_000001_create_integrations::Migration),
            Box::new(m20261118_000001_add_kind_to_tags::Migration),
            Box::new(m20261119_000001_add_layout_to_categories::Migration),
            Box::new(m20261124_000001_add_parent_to_tags::Migration),
            Box::new(m20261201_000001_create_category_highlights::Migration),
            // rustcms:migrations
        ];
        migrations.extend(app);
        migrations
    }
}
// #endregion migrator
