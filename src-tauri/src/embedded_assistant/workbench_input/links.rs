//! Only the pinned parent observes trusted activation and consumes the message
//! ID. The broker never treats an input field as proof of a user gesture.
use super::{
    files::{BoundFile, LocalPath, Project},
    maya::Maya,
    Failure, Frame, Grant,
};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

type Reveal = fn(&BoundFile, &dyn Fn() -> bool) -> Result<LocalPath, Failure>;

pub(super) enum Link {
    Reveal(LocalPath),
    Select { scene: LocalPath, object: String },
}

fn node(name: &str) -> bool {
    let segment = |s: &str| {
        let mut bytes = s.bytes();
        bytes
            .next()
            .is_some_and(|b| b == b'_' || b.is_ascii_alphabetic())
            && bytes.all(|b| b == b'_' || b.is_ascii_alphanumeric())
    };
    let qualified = |s: &str| s.split(':').all(segment);
    name.len() <= 256
        && match name.strip_prefix('|') {
            Some(dag) => dag.split('|').all(qualified),
            None => qualified(name),
        }
}

impl Link {
    pub(super) fn reveal(path: &Value) -> Result<Self, Failure> {
        Ok(Self::Reveal(LocalPath::parse(
            path.as_str().ok_or(Failure::InvalidRequest)?,
        )?))
    }

    pub(super) fn select(scene: &Value, object: &Value) -> Result<Self, Failure> {
        let scene = LocalPath::scene(scene.as_str().ok_or(Failure::InvalidRequest)?)?;
        let object = object
            .as_str()
            .filter(|v| node(v))
            .ok_or(Failure::InvalidRequest)?;
        Ok(Self::Select {
            scene,
            object: object.to_owned(),
        })
    }
}

pub(super) struct Offer {
    select: bool,
}

impl Offer {
    pub(super) fn actions(&self) -> Value {
        if self.select {
            json!(["revealFile", "selectObject"])
        } else {
            json!(["revealFile"])
        }
    }
}

impl Frame {
    pub(super) async fn offer(&self, grant: &Arc<Grant>) -> Result<&Offer, Failure> {
        self.check(grant)?;
        if let Some(offer) = self.links.get() {
            return Ok(offer);
        }
        // A local picker is available to every linked host. Never load a Maya
        // skill to populate a menu or let discovery block the other inputs.
        let select = match Maya::bound(self, grant) {
            Ok(maya) => matches!(
                tokio::time::timeout(Duration::from_millis(1500), maya.require_tools(true)).await,
                Ok(Ok(()))
            ),
            Err(_) => false,
        };
        self.check(grant)?;
        Ok(self.links.get_or_init(|| Offer { select }))
    }

    pub(super) async fn remember_project(
        &self,
        grant: &Arc<Grant>,
        path: &str,
    ) -> Result<(), Failure> {
        // The picker can legitimately return a path outside the narrower link grammar.
        let root = LocalPath::parse(path).ok();
        let project = tokio::task::spawn_blocking(move || {
            root.and_then(|root| Project::picked(root).ok())
                .map(Arc::new)
        })
        .await
        .map_err(|_| Failure::Unavailable)?;
        self.check(grant)?;
        *self.project.lock().map_err(|_| Failure::Unavailable)? = project;
        Ok(())
    }

    async fn target(&self, grant: &Arc<Grant>, path: LocalPath) -> Result<BoundFile, Failure> {
        let project = self
            .project
            .lock()
            .map_err(|_| Failure::Unavailable)?
            .clone();
        if let Some(root) = project.filter(|root| root.contains(&path)) {
            return tokio::task::spawn_blocking(move || BoundFile::in_project(path, &root))
                .await
                .map_err(|_| Failure::Unavailable)?;
        }
        if !path.is_scene() {
            return Err(Failure::Unauthorized);
        }
        let maya = Maya::bound(self, grant)?;
        maya.require_tools(false).await?;
        Ok(maya.scene_file(path).await?.0)
    }

    pub(super) async fn follow(
        self: &Arc<Self>,
        grant: &Arc<Grant>,
        link: Link,
        reveal: Reveal,
    ) -> Result<Value, Failure> {
        let offer = self.links.get().ok_or(Failure::Unauthorized)?;
        self.check(grant)?;
        if grant.dictation.busy() {
            return Err(Failure::Conflict);
        }
        // Bound the whole interaction, including both registration checks.
        tokio::time::timeout(Duration::from_secs(9), async {
            self.validate().await?;
            let result = match link {
                Link::Reveal(path) => {
                    let file = self.target(grant, path).await?;
                    self.validate().await?;
                    // A dropped request must not launch a delayed blocking worker.
                    let live = Arc::new(());
                    let pending = Arc::downgrade(&live);
                    let frame = Arc::clone(self);
                    let owner = Arc::clone(grant);
                    tokio::task::spawn_blocking(move || {
                        let selected = reveal(&file, &|| {
                            pending.strong_count() != 0
                                && frame.check(&owner).is_ok()
                                && !owner.dictation.busy()
                        })?;
                        file.confirm(&selected)
                    })
                    .await
                    .map_err(|_| Failure::Unavailable)??;
                    json!({"action":"revealFile","revealed":true})
                }
                Link::Select { scene, object } if offer.select => {
                    Maya::bound(self, grant)?.select(scene, &object).await?;
                    json!({"action":"selectObject","selected":object})
                }
                Link::Select { .. } => return Err(Failure::SkillUnavailable),
            };
            self.reply(grant, true, result).await
        })
        .await
        .map_err(|_| Failure::Unavailable)?
    }
}
