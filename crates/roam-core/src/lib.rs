//! Backend-agnostic core for Roam.
//!
//! The storage layer is independent of the UI and can be tested without a
//! window. Everything that talks to a storage backend goes through [`Vfs`], and
//! everything that touches the tokio runtime goes through [`Rt`].

pub mod cache;
pub mod dirs;
pub mod error;
pub mod fmt;
pub mod menu;
pub mod model;
mod nfs;
#[cfg(feature = "sftp")]
mod sftp;
#[cfg(feature = "sftp")]
pub use sftp::SftpHostKey;
pub mod path;
pub mod preview;
pub mod profile;
pub mod rt;
pub mod service;
mod sharepoint;
mod sharepoint_auth;
pub mod transfer;
pub mod tree;
pub mod vfs;
pub mod zip_download;

pub use cache::{CacheEntry, ListingCache};
pub use error::{Error, Recovery, Result};
pub use menu::{EntryAction, MenuItem};
pub use model::{
    DirEntry, EntryKind, Generation, ObjectVersion, RemotePath, SessionId, SortKey, ViewOptions,
    matches_filter, sort_indices, view_indices,
};
pub use preview::{ImageKind, PreviewKind};
pub use profile::{Profile, ProfileId, ProfileStore};
pub use rt::Rt;
pub use service::{Field, FieldKind, Role, Service};
pub use sharepoint_auth::SharePointAuthMethod;
pub use transfer::{
    Operation, TaskId, TaskProgress, TaskSnapshot, TaskState, Transfer, TransferEngine,
    TransferOverview, plan_download, plan_duplicate_dir, plan_move_dir, plan_upload,
};
pub use tree::{DirTree, TreeRow};
pub use vfs::{Listing, Vfs};
