//! Live dictation proxy for web access.
//!
//! The chat mic button streams 16 kHz mono PCM to a speech-to-text server and
//! shows the text while the user talks. That server is apl-speech's live
//! endpoint (`WS /v1/audio/stream`), which listens on 127.0.0.1 only. A phone
//! using web access cannot reach it, so jean-server passes the socket through:
//! browser <-> `/api/dictation` (behind Jean's normal auth) <-> apl-speech.
//!
//! Frames are relayed as they are. The protocol (binary PCM frames, a
//! `{"type":"stop"}` text frame, `partial`/`final`/`error` JSON replies) is
//! owned by apl-speech; see `src/lib/dictation.ts` for the client side. The
//! native desktop app connects to apl-speech directly and does not use this.

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::Query;
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use tokio_tungstenite::tungstenite::Message as UpstreamMessage;

/// apl-speech's live dictation socket on this host. Hard-coded on purpose:
/// dictation is a dante-only feature with no settings.
pub const DICTATION_UPSTREAM: &str = "ws://127.0.0.1:8853/v1/audio/stream";

/// `GET /api/dictation?prompt=...` — upgrade and relay to apl-speech.
pub async fn dictation_ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let url = upstream_url(DICTATION_UPSTREAM, params.get("prompt").map(String::as_str));
    ws.on_upgrade(move |socket| relay(socket, url))
}

/// The upstream URL with the optional vocabulary prompt query-encoded. Only
/// `prompt` is forwarded: the client's query also carries Jean's access
/// token, which must never leave this process.
pub fn upstream_url(base: &str, prompt: Option<&str>) -> String {
    match prompt.map(str::trim).filter(|p| !p.is_empty()) {
        Some(prompt) => reqwest::Url::parse_with_params(base, &[("prompt", prompt)])
            .map(|u| u.to_string())
            .unwrap_or_else(|_| base.to_string()),
        None => base.to_string(),
    }
}

fn error_frame(message: &str) -> Message {
    Message::Text(
        serde_json::json!({ "type": "error", "message": message })
            .to_string()
            .into(),
    )
}

/// Relay frames both ways until either side closes.
pub async fn relay(client: WebSocket, upstream_url: String) {
    let (mut client_tx, mut client_rx) = client.split();

    let upstream = match tokio_tungstenite::connect_async(upstream_url.as_str()).await {
        Ok((ws, _)) => ws,
        Err(e) => {
            log::warn!("Dictation: speech server unreachable at {upstream_url}: {e}");
            let _ = client_tx
                .send(error_frame(
                    "The speech server (apl-speech on port 8853) is not reachable.",
                ))
                .await;
            let _ = client_tx.send(Message::Close(None)).await;
            return;
        }
    };
    let (mut up_tx, mut up_rx) = upstream.split();

    let client_to_upstream = async {
        while let Some(Ok(msg)) = client_rx.next().await {
            let forwarded = match msg {
                Message::Binary(bytes) => UpstreamMessage::Binary(bytes),
                Message::Text(text) => UpstreamMessage::text(text.as_str()),
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => continue,
            };
            if up_tx.send(forwarded).await.is_err() {
                break;
            }
        }
        let _ = up_tx.close().await;
    };

    let upstream_to_client = async {
        while let Some(Ok(msg)) = up_rx.next().await {
            let forwarded = match msg {
                UpstreamMessage::Text(text) => Message::Text(text.as_str().into()),
                UpstreamMessage::Binary(bytes) => Message::Binary(bytes),
                UpstreamMessage::Close(_) => break,
                _ => continue,
            };
            if client_tx.send(forwarded).await.is_err() {
                break;
            }
        }
        let _ = client_tx.send(Message::Close(None)).await;
    };

    // The client keeps its side open after `stop` to wait for `final`; apl
    // closes after sending it, which ends `upstream_to_client` and the relay.
    tokio::select! {
        _ = client_to_upstream => {}
        _ = upstream_to_client => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Router;
    use tokio::net::TcpListener;

    #[test]
    fn upstream_url_forwards_only_an_encoded_prompt() {
        assert_eq!(upstream_url(DICTATION_UPSTREAM, None), DICTATION_UPSTREAM);
        assert_eq!(
            upstream_url(DICTATION_UPSTREAM, Some("  ")),
            DICTATION_UPSTREAM
        );
        assert_eq!(
            upstream_url(DICTATION_UPSTREAM, Some("Jean, worktree & co")),
            "ws://127.0.0.1:8853/v1/audio/stream?prompt=Jean%2C+worktree+%26+co"
        );
    }

    /// A stand-in apl-speech: echoes the byte count of each binary frame as a
    /// `partial`, answers `stop` with a `final`, then closes.
    async fn fake_upstream() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let mut bytes = 0usize;
            while let Some(Ok(msg)) = ws.next().await {
                match msg {
                    UpstreamMessage::Binary(b) => {
                        bytes += b.len();
                        let reply =
                            format!(r#"{{"type":"partial","committed":"","partial":"{bytes}"}}"#);
                        ws.send(UpstreamMessage::text(reply)).await.unwrap();
                    }
                    UpstreamMessage::Text(t) if t.as_str().contains("stop") => {
                        let reply = format!(r#"{{"type":"final","text":"{bytes} bytes"}}"#);
                        ws.send(UpstreamMessage::text(reply)).await.unwrap();
                        let _ = ws.close(None).await;
                        break;
                    }
                    _ => {}
                }
            }
        });
        format!("ws://{addr}/v1/audio/stream")
    }

    async fn serve_relay(upstream: String) -> String {
        let app = Router::new().route(
            "/api/dictation",
            get(move |ws: WebSocketUpgrade| {
                let upstream = upstream.clone();
                async move { ws.on_upgrade(move |socket| relay(socket, upstream)) }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("ws://{addr}/api/dictation")
    }

    async fn next_text<S>(ws: &mut S) -> String
    where
        S: StreamExt<Item = Result<UpstreamMessage, tokio_tungstenite::tungstenite::Error>> + Unpin,
    {
        loop {
            match ws.next().await.expect("socket closed early").unwrap() {
                UpstreamMessage::Text(t) => return t.to_string(),
                _ => continue,
            }
        }
    }

    #[tokio::test]
    async fn relays_audio_up_and_transcripts_down_until_final() {
        let relay_url = serve_relay(fake_upstream().await).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(relay_url.as_str())
            .await
            .unwrap();

        ws.send(UpstreamMessage::Binary(vec![0u8; 3200].into()))
            .await
            .unwrap();
        assert!(next_text(&mut ws).await.contains(r#""partial":"3200""#));
        ws.send(UpstreamMessage::Binary(vec![0u8; 800].into()))
            .await
            .unwrap();
        assert!(next_text(&mut ws).await.contains(r#""partial":"4000""#));

        ws.send(UpstreamMessage::text(r#"{"type":"stop"}"#))
            .await
            .unwrap();
        assert!(next_text(&mut ws).await.contains(r#""text":"4000 bytes""#));
        // The relay closes the client once apl has closed.
        loop {
            match ws.next().await {
                None | Some(Err(_)) | Some(Ok(UpstreamMessage::Close(_))) => break,
                Some(Ok(_)) => continue,
            }
        }
    }

    #[tokio::test]
    async fn reports_an_unreachable_speech_server_to_the_client() {
        // Bind then drop: a port with nothing listening.
        let dead = TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap()
            .local_addr()
            .unwrap();
        let relay_url = serve_relay(format!("ws://{dead}/v1/audio/stream")).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(relay_url.as_str())
            .await
            .unwrap();
        let text = next_text(&mut ws).await;
        assert!(text.contains(r#""type":"error""#), "{text}");
        assert!(text.contains("not reachable"), "{text}");
    }

    /// Live seam check against the real apl-speech on this host:
    /// `cargo test -p jean-core dictation -- --ignored`.
    #[tokio::test]
    #[ignore = "live: needs apl-speech listening on 127.0.0.1:8853"]
    async fn live_relay_reaches_apl_speech() {
        let relay_url = serve_relay(upstream_url(DICTATION_UPSTREAM, Some("Jean"))).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(relay_url.as_str())
            .await
            .unwrap();
        // One second of silence, then stop: apl must answer with a final frame.
        ws.send(UpstreamMessage::Binary(vec![0u8; 32_000].into()))
            .await
            .unwrap();
        ws.send(UpstreamMessage::text(r#"{"type":"stop"}"#))
            .await
            .unwrap();
        loop {
            let text = next_text(&mut ws).await;
            let frame: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_ne!(frame["type"], "error", "{text}");
            if frame["type"] == "final" {
                break;
            }
        }
    }
}
