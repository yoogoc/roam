//! Run OpenDAL operations on a Tokio runtime even when the caller uses a
//! different executor. Await the handle returned by [`Rt::spawn`] without
//! blocking the calling thread or polling network futures outside Tokio.

use std::future::Future;
use std::sync::OnceLock;

use tokio::runtime::{Builder, Handle, Runtime};

use crate::{Error, Result};

/// The runtime outlives every `Rt` handle and is never dropped, which also
/// avoids the "cannot drop a runtime from within an async context" panic.
static RUNTIME: OnceLock<Runtime> = OnceLock::new();

#[derive(Clone)]
pub struct Rt {
    handle: Handle,
}

impl Rt {
    pub fn new() -> Result<Self> {
        let runtime = RUNTIME.get_or_init(|| {
            Builder::new_multi_thread()
                .worker_threads(4)
                .thread_name("roam-io")
                // enable_all() brings up the IO and time drivers. Local `fs`
                // does not need them, but M2's reqwest-backed services do, and
                // a missing reactor fails at runtime rather than compile time.
                .enable_all()
                .build()
                .expect("failed to build the roam-io tokio runtime")
        });

        Ok(Self {
            handle: runtime.handle().clone(),
        })
    }

    /// Attach to an already-running tokio runtime instead of creating one.
    /// Used by tests running under `#[tokio::test]`.
    pub fn from_current() -> Result<Self> {
        Handle::try_current()
            .map(|handle| Self { handle })
            .map_err(|e| Error::Config(format!("no tokio runtime available: {e}")))
    }

    pub fn handle(&self) -> &Handle {
        &self.handle
    }

    /// Run a fallible future on the tokio runtime and await it from any
    /// executor. A cancelled or panicked task surfaces as [`Error::Cancelled`].
    pub fn spawn<F, T>(&self, fut: F) -> impl Future<Output = Result<T>> + Send + 'static
    where
        F: Future<Output = Result<T>> + Send + 'static,
        T: Send + 'static,
    {
        let join = self.handle.spawn(fut);
        async move { join.await.map_err(Error::from)? }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spawned_work_is_awaitable_off_the_tokio_runtime() {
        let rt = Rt::new().unwrap();

        // futures::executor::block_on stands in for a UI executor here: a
        // foreign executor that knows nothing about tokio.
        let got = futures::executor::block_on(rt.spawn(async { Ok::<_, Error>(7u32) }));
        assert_eq!(got.unwrap(), 7);
    }

    #[test]
    fn a_panicking_task_becomes_cancelled_not_a_process_abort() {
        let rt = Rt::new().unwrap();
        let got: Result<()> = futures::executor::block_on(rt.spawn(async {
            panic!("boom");
        }));
        assert!(got.unwrap_err().is_cancelled());
    }

    #[test]
    fn errors_propagate_through_the_bridge() {
        let rt = Rt::new().unwrap();
        let got: Result<()> =
            futures::executor::block_on(rt.spawn(async { Err(Error::Config("bad root".into())) }));
        assert_eq!(got.unwrap_err().user_message(), "bad root");
    }
}
