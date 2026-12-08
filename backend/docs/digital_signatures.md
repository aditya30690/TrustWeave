# Digital signatures for fingerprint records

TrustWeave can sign a saved fingerprint record with an Ed25519 key that only the backend holds, and later check an
uploaded file against that signature.

## What a signature means (and does not mean)

The server signs one small text, the **provenance payload**:

| Field | Source |
| --- | --- |
| `record_id` | the saved record |
| `sha256` | the record's SHA-256 (already computed by `/api/verification/analyze`; never recomputed differently) |
| `filename`, `file_size_bytes`, `content_type` | the saved record |
| `signed_at` | the server's own UTC clock when it signed (the client cannot set it) |
| `version` | `trustweave.provenance.v1`, so a signature cannot be reused for another purpose |

A **VALID** result means: TrustWeave's key signed this record, the record has not been changed since, and the file you
uploaded has the same SHA-256 as the signed one.

It does **not** prove who created the file, that the file was genuine when it was first uploaded, or that its content is
true. It is an integrity and history check only, and there is no score or percentage anywhere.

## Results of `verify`

| Status | Meaning |
| --- | --- |
| `VALID` | Signature is genuine and the file's SHA-256 matches the signed one. |
| `FILE_MODIFIED` | Signature is genuine, but the file's SHA-256 is different. |
| `INVALID_SIGNATURE` | The saved signature could not be validated (see `reason`). |
| `SIGNATURE_UNAVAILABLE` | The record has no signature. |

`reason` for `INVALID_SIGNATURE`: `SIGNATURE_MISMATCH` (signature or payload was altered), `UNTRUSTED_KEY` (signed by a
key other than the server's current key), `RECORD_CHANGED_AFTER_SIGNING`, `UNSUPPORTED_ALGORITHM`, `UNSUPPORTED_PAYLOAD`.

## Endpoints (login required; the record must be yours)

* `POST /api/signatures/records/{record_id}/sign` signs the record. `201` when signed, `200` with
  `already_signed: true` if it was signed before (the first signature is returned unchanged; nothing is re-signed).
* `POST /api/signatures/records/{record_id}/verify` with a multipart `file` field. Returns the status above.

Not logged in: `401`. Someone else's record, an anonymous (unowned) record and a record that does not exist all give the
same `404`. Signing not set up on the server: `503`.

## Key setup (once per environment)

1. Install the dependency in the backend virtual environment, then add the version it installs to `requirements.txt`:

   ```powershell
   .\.venv\Scripts\python.exe -m pip install cryptography
   .\.venv\Scripts\python.exe -m pip freeze | findstr /i "cryptography"
   ```

2. Generate a key. The script only prints; it writes nothing and reads nothing:

   ```powershell
   .\.venv\Scripts\python.exe scripts\generate_signing_key.py
   ```

3. Copy the `SIGNING_PRIVATE_KEY=...` line into `backend\.env` (the gitignored file the app already reads for
   `SUPABASE_DB_URL`). In production put the same value in the host's secret store or environment variables instead.
4. Restart the backend. The same value gives the same key on every restart. The app **never generates a key itself**; if the
   variable is missing or malformed the signing endpoints answer `503` and nothing is signed.

Rules for the private key: never commit it, never paste it into chat or tickets, never send it to the frontend, and keep a
secure backup. It is held as a secret value inside the app, so it is not shown in `repr()` or logs, and it is never saved in
the database (only the public key and its `key_id` are).

### Replacing the key

Verification trusts **only the server's current key**. If you replace `SIGNING_PRIVATE_KEY`, every earlier signature
reports `INVALID_SIGNATURE` with reason `UNTRUSTED_KEY`, because the app can no longer tell whether the old key was
legitimate. Supporting several trusted public keys (key rotation) is not part of this task.

## Database migration (005)

`migrations/005_record_signatures.sql` creates one new table, `public.record_signatures`, with one row per signed record.
It is additive: it changes no existing table or row. It requires migration 002 (it assumes `verification_records.id` is a
uuid, as 002 states) and is safe to run twice.

1. Review the file, then run it the same way you ran 002 and 004 (for example in the Supabase SQL editor).
2. Check it: `SELECT COUNT(*) FROM public.record_signatures;` should return `0`.
3. Until it is applied, sign and verify answer `500` ("Has the signature migration (005) been applied?"). Every existing
   endpoint keeps working because none of them uses the new table.

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest tests\test_signatures.py -v
```
