//! MaintAInable analyzer core.
//!
//! Reads source files with tree-sitter, measures every function, reads git
//! history with gix, and combines both into a 0 to 100 risk score. Changes
//! mode judges new and changed code on its own terms and gives each function a
//! Pass, Review or Refactor verdict.

pub mod lang;
pub mod extract;
pub mod dup;
pub mod report;
pub mod config;
pub mod walk;
pub mod score;
pub mod churn;
pub mod lineage;
pub mod baseline;
pub mod split;
pub mod assist;
pub mod insights;
pub mod history;
pub mod cache;
pub mod changes;
pub mod checks;
pub mod analyze;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
