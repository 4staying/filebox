//! Filebox QUIC data path. The authenticated WSS control socket supplies
//! the complete ephemeral leaf (not an ambient CA) and a one-use capability.
//! Never send the ticket as early data or accept a caller-provided hostname.
use crate::message::QuicOffer;
use quinn::{ClientConfig, ServerConfig, TransportConfig, VarInt};
pub use quinn::{Connection, Endpoint};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use std::{io, net::SocketAddr, sync::Arc, time::Duration};
use uuid::Uuid;

const NAME: &str = "filebox.invalid";
const ALPN: &[u8] = b"filebox-fwd/3";
pub const MAX_STREAMS: u32 = 512;

fn transport() -> Arc<TransportConfig> {
    let mut cfg = TransportConfig::default();
    cfg.max_concurrent_bidi_streams(1u32.into())
        .max_concurrent_uni_streams(MAX_STREAMS.into())
        .stream_receive_window(VarInt::from_u32(512 * 1024))
        .receive_window(VarInt::from_u32(8 * 1024 * 1024))
        .send_window(8 * 1024 * 1024)
        .datagram_receive_buffer_size(None)
        .keep_alive_interval(Some(Duration::from_secs(12)))
        .max_idle_timeout(Some(Duration::from_secs(120).try_into().unwrap()));
    Arc::new(cfg)
}

pub fn identity() -> io::Result<(ServerConfig, Vec<u8>)> {
    let mut params = rcgen::CertificateParams::new(vec![NAME.into()]).map_err(io::Error::other)?;
    let now = time::OffsetDateTime::now_utc();
    params.not_before = now - time::Duration::hours(1);
    params.not_after = now + time::Duration::days(2);
    let key = rcgen::KeyPair::generate().map_err(io::Error::other)?;
    let cert = params.self_signed(&key).map_err(io::Error::other)?.der().clone();
    let mut tls = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(io::Error::other)?
        .with_no_client_auth()
        .with_single_cert(vec![cert.clone()], PrivatePkcs8KeyDer::from(key.serialize_der()).into())
        .map_err(io::Error::other)?;
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let crypto = quinn::crypto::rustls::QuicServerConfig::try_from(tls).map_err(io::Error::other)?;
    let mut config = ServerConfig::with_crypto(Arc::new(crypto));
    config.transport_config(transport()).migration(false);
    Ok((config, cert.to_vec()))
}

fn client_config(cert: &[u8]) -> io::Result<ClientConfig> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add(CertificateDer::from(cert)).map_err(io::Error::other)?;
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13]).map_err(io::Error::other)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let crypto = quinn::crypto::rustls::QuicClientConfig::try_from(tls).map_err(io::Error::other)?;
    let mut cfg = ClientConfig::new(Arc::new(crypto));
    cfg.transport_config(transport());
    Ok(cfg)
}

/// Cycle addresses of the configured Hub on successive offers. In
/// particular, an unreachable AAAA record must not pin all retries to IPv6.
/// One ticket is used for only one address, never raced across destinations.
#[derive(Default)]
pub struct Dialer {
    next: usize,
}

impl Dialer {
    fn select(&mut self, addresses: &[SocketAddr]) -> io::Result<SocketAddr> {
        if addresses.is_empty() { return Err(io::ErrorKind::AddrNotAvailable.into()); }
        let index = self.next % addresses.len();
        // Advance before awaiting the handshake: cancellation on timeout
        // must also move on to the next address.
        self.next = index + 1;
        Ok(addresses[index])
    }

    pub async fn dial(&mut self, host: &str, offer: &QuicOffer) -> io::Result<Connection> {
        if offer.port == 0 || offer.cert_der.len() > 4096 { return Err(io::ErrorKind::InvalidInput.into()); }
        let addresses: Vec<_> = tokio::net::lookup_host((host, offer.port)).await?.collect();
        let addr = self.select(&addresses)?;
        let bind = if addr.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
        let endpoint = Endpoint::client(bind.parse().unwrap())?;
        let conn = connect(&endpoint, addr, offer).await?;
        self.next -= 1;
        Ok(conn)
    }
}

pub async fn connect(endpoint: &Endpoint, addr: SocketAddr, offer: &QuicOffer) -> io::Result<Connection> {
    let conn = endpoint.connect_with(client_config(&offer.cert_der)?, addr, NAME)
        .map_err(io::Error::other)?.await.map_err(io::Error::other)?;
    let identity = conn.peer_identity().and_then(|p| p.downcast::<Vec<CertificateDer<'static>>>().ok())
        .ok_or(io::ErrorKind::PermissionDenied)?;
    if identity.first().map(|c| c.as_ref()) != Some(offer.cert_der.as_slice()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let (mut tx, mut rx) = conn.open_bi().await.map_err(io::Error::other)?;
    tx.write_all(offer.ticket.as_bytes()).await.map_err(io::Error::other)?;
    tx.finish().map_err(io::Error::other)?;
    if rx.read_to_end(1).await.map_err(io::Error::other)? != [1] {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(conn)
}

/// Do not attach until the Hub has atomically consumed the matching ticket.
pub async fn authenticate<T>(
    conn: &Connection, claim: impl FnOnce(Uuid) -> Option<T>,
) -> io::Result<T> {
    let (mut tx, mut rx) = conn.accept_bi().await.map_err(io::Error::other)?;
    let raw = rx.read_to_end(16).await.map_err(io::Error::other)?;
    let ticket = Uuid::from_slice(&raw).map_err(io::Error::other)?;
    let owner = claim(ticket).ok_or(io::ErrorKind::PermissionDenied)?;
    tx.write_all(&[1]).await.map_err(io::Error::other)?;
    tx.finish().map_err(io::Error::other)?;
    Ok(owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_offers_rotate_only_among_addresses_of_the_configured_host() {
        let addresses = ["[2001:db8::1]:443".parse().unwrap(), "192.0.2.1:443".parse().unwrap()];
        let mut dialer = Dialer::default();
        assert!(dialer.select(&[]).is_err());
        assert_eq!(dialer.select(&addresses).unwrap(),addresses[0]);
        assert_eq!(dialer.select(&addresses).unwrap(),addresses[1]);
        assert_eq!(dialer.select(&addresses).unwrap(),addresses[0]);
        assert_eq!(dialer.select(&addresses[1..]).unwrap(),addresses[1]);
    }
}
