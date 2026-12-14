use anyhow::{Context, Result};
use reqwest::multipart;
use smart_common::InferenceResult;

fn include_faces_form_value(include_faces: bool) -> &'static str {
    if include_faces { "true" } else { "false" }
}

#[derive(Clone)]
pub struct InferenceClient {
    client: reqwest::Client,
    base_url: String,
    token: String,
}

impl InferenceClient {
    pub fn new(base_url: String, token: String) -> Result<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(30))
            .pool_max_idle_per_host(8)
            .build()?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            token,
        })
    }

    pub async fn analyze(&self, jpeg: &[u8], include_faces: bool) -> Result<InferenceResult> {
        let file = multipart::Part::bytes(jpeg.to_vec())
            .file_name("frame.jpg")
            .mime_str("image/jpeg")?;
        let form = multipart::Form::new()
            .part("frame", file)
            .text("include_faces", include_faces_form_value(include_faces));

        let result = self
            .client
            .post(format!("{}/v1/analyze", self.base_url))
            .bearer_auth(&self.token)
            .multipart(form)
            .send()
            .await
            .context("inference service request failed")?
            .error_for_status()
            .context("inference service rejected the frame")?
            .json::<InferenceResult>()
            .await
            .context("inference service returned an invalid response")?;

        for face in &result.faces {
            if face.embedding.len() != smart_common::EMBEDDING_DIMENSIONS {
                anyhow::bail!(
                    "inference returned a face embedding with {} dimensions, expected 512",
                    face.embedding.len()
                );
            }
            if face.embedding.iter().any(|value| !value.is_finite()) {
                anyhow::bail!("inference returned a non-finite face embedding");
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::include_faces_form_value;

    #[test]
    fn regular_camera_disables_face_inference() {
        assert_eq!(include_faces_form_value(false), "false");
    }

    #[test]
    fn attendance_camera_enables_face_inference() {
        assert_eq!(include_faces_form_value(true), "true");
    }
}
