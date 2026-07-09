"""Generate a self-signed PKI for Hermes deployment.

Produces:
    keys/ca.crt        — root CA cert (install in every board firmware)
    keys/ca.key        — root CA private key (keep offline / in HSM)
    keys/broker.crt    — broker server cert, signed by CA
    keys/broker.key    — broker server private key
    keys/api.crt       — REST/WS API server cert
    keys/api.key       — REST/WS API server private key
    keys/board.crt     — client cert for boards (per-board version: see --board-id)
    keys/board.key     — client key

For a real deployment use a proper internal PKI / HSM. This script is for
bench / pilot deployments where rolling your own is acceptable.

Usage:
    python -m ota.gen_certs                                  # creates CA + broker + api
    python -m ota.gen_certs --board-id board-001             # adds a client cert
    python -m ota.gen_certs --reset                          # delete & regenerate everything
"""
from __future__ import annotations

import argparse
import datetime as _dt
import ipaddress
import shutil
import sys
from pathlib import Path
from typing import Optional

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from .config import get_settings

VALID_DAYS = 365 * 5


def _name(common_name: str, org: str = "Hermes IoT") -> x509.Name:
    return x509.Name([
        x509.NameAttribute(NameOID.COUNTRY_NAME, "IN"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, org),
        x509.NameAttribute(NameOID.COMMON_NAME, common_name),
    ])


def _gen_key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def _write_key(path: Path, key: ec.EllipticCurvePrivateKey) -> None:
    path.write_bytes(key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ))


def _write_cert(path: Path, cert: x509.Certificate) -> None:
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))


def _build_cert(subject: x509.Name, issuer: x509.Name,
                subject_key: ec.EllipticCurvePublicKey,
                signing_key: ec.EllipticCurvePrivateKey,
                is_ca: bool = False,
                san_dns: Optional[list] = None,
                san_ip: Optional[list] = None) -> x509.Certificate:
    now = _dt.datetime.now(_dt.timezone.utc)
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(subject_key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - _dt.timedelta(minutes=5))
        .not_valid_after(now + _dt.timedelta(days=VALID_DAYS))
    )
    if is_ca:
        builder = builder.add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        builder = builder.add_extension(
            x509.KeyUsage(digital_signature=False, content_commitment=False,
                          key_encipherment=False, data_encipherment=False,
                          key_agreement=False, key_cert_sign=True, crl_sign=True,
                          encipher_only=False, decipher_only=False),
            critical=True,
        )
    else:
        builder = builder.add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        builder = builder.add_extension(
            x509.KeyUsage(digital_signature=True, content_commitment=False,
                          key_encipherment=True, data_encipherment=False,
                          key_agreement=True, key_cert_sign=False, crl_sign=False,
                          encipher_only=False, decipher_only=False),
            critical=True,
        )
        builder = builder.add_extension(
            x509.ExtendedKeyUsage([
                x509.oid.ExtendedKeyUsageOID.SERVER_AUTH,
                x509.oid.ExtendedKeyUsageOID.CLIENT_AUTH,
            ]),
            critical=False,
        )

    san: list = []
    for dns in (san_dns or []):
        san.append(x509.DNSName(dns))
    for ip in (san_ip or []):
        try:
            san.append(x509.IPAddress(ipaddress.ip_address(ip)))
        except ValueError:
            pass
    if san:
        builder = builder.add_extension(x509.SubjectAlternativeName(san), critical=False)

    return builder.sign(signing_key, hashes.SHA256())


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--reset", action="store_true", help="delete and regenerate everything")
    p.add_argument("--board-id", help="also issue a client cert for this board id")
    p.add_argument("--broker-host", default="hermes-broker", help="DNS name for broker SAN")
    p.add_argument("--broker-ip", default="127.0.0.1", help="IP address for broker SAN")
    p.add_argument("--api-host", default="hermes-api", help="DNS name for API SAN")
    args = p.parse_args()

    keys_dir = Path(get_settings().keys_dir)
    if args.reset and keys_dir.exists():
        shutil.rmtree(keys_dir)
    keys_dir.mkdir(parents=True, exist_ok=True)

    ca_key_path = keys_dir / "ca.key"
    ca_crt_path = keys_dir / "ca.crt"

    if not ca_crt_path.exists():
        ca_key = _gen_key()
        ca_name = _name("Hermes Internal CA")
        ca_crt = _build_cert(ca_name, ca_name, ca_key.public_key(), ca_key, is_ca=True)
        _write_key(ca_key_path, ca_key)
        _write_cert(ca_crt_path, ca_crt)
        print(f"  + {ca_crt_path}")
    else:
        ca_key = serialization.load_pem_private_key(ca_key_path.read_bytes(), password=None)
        ca_crt = x509.load_pem_x509_certificate(ca_crt_path.read_bytes())
        print(f"  · {ca_crt_path} (kept)")
    assert isinstance(ca_key, ec.EllipticCurvePrivateKey)

    # Broker server cert
    bkey_path = keys_dir / "broker.key"
    bcrt_path = keys_dir / "broker.crt"
    if args.reset or not bcrt_path.exists():
        bkey = _gen_key()
        bcrt = _build_cert(_name(args.broker_host), ca_crt.subject,
                           bkey.public_key(), ca_key,
                           san_dns=[args.broker_host, "localhost"],
                           san_ip=[args.broker_ip])
        _write_key(bkey_path, bkey)
        _write_cert(bcrt_path, bcrt)
        print(f"  + {bcrt_path}")

    # API server cert
    akey_path = keys_dir / "api.key"
    acrt_path = keys_dir / "api.crt"
    if args.reset or not acrt_path.exists():
        akey = _gen_key()
        acrt = _build_cert(_name(args.api_host), ca_crt.subject,
                           akey.public_key(), ca_key,
                           san_dns=[args.api_host, "localhost"],
                           san_ip=["127.0.0.1"])
        _write_key(akey_path, akey)
        _write_cert(acrt_path, acrt)
        print(f"  + {acrt_path}")

    # Optional per-board client cert
    if args.board_id:
        ckey_path = keys_dir / f"{args.board_id}.key"
        ccrt_path = keys_dir / f"{args.board_id}.crt"
        ckey = _gen_key()
        ccrt = _build_cert(_name(args.board_id), ca_crt.subject,
                           ckey.public_key(), ca_key)
        _write_key(ckey_path, ckey)
        _write_cert(ccrt_path, ccrt)
        print(f"  + {ccrt_path}  ({args.board_id})")

    print()
    print(f"Set in .env to enable TLS:")
    print(f"  HERMES_BROKER_TLS_ENABLED=true")
    print(f"  HERMES_BROKER_TLS_CA={ca_crt_path}")
    print(f"  HERMES_BROKER_TLS_CERT={bcrt_path}")
    print(f"  HERMES_BROKER_TLS_KEY={bkey_path}")
    print(f"  HERMES_API_TLS_ENABLED=true")
    print(f"  HERMES_API_TLS_CERT={acrt_path}")
    print(f"  HERMES_API_TLS_KEY={akey_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
