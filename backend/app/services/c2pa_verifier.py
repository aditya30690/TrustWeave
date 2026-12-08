
import io

from c2pa import Context, Reader


def verify_c2pa(data: bytes) -> dict:
    """
    Read embedded C2PA Content Credentials and return the SDK's
    validation report. Does not modify the uploaded image.
    """

    try:
        # Prevent fetching remote manifests during upload analysis.
        context = Context.from_dict({
            "verify": {
                "remote_manifest_fetch": False
            }
        })

        with context:
            stream = io.BytesIO(data)
            reader = Reader.try_create(stream=stream, context=context)

            if reader is None:
                return {
                    "status": "not_found",
                    "credentials_found": False,
                    "validation_state": None,
                    "message": "No embedded C2PA Content Credentials were found."
                }

            with reader:
                validation_state = reader.get_validation_state()
                validation_results = reader.get_validation_results()
                active_manifest = reader.get_active_manifest() or {}

                return {
                    "status": "found",
                    "credentials_found": True,
                    "validation_state": validation_state,
                    "validation_results": validation_results,
                    "claim_generator": active_manifest.get("claim_generator"),
                    "message": (
                        "C2PA credentials found. Review the validation state "
                        "and results before drawing conclusions."
                    )
                }

    except Exception:
        return {
            "status": "error",
            "credentials_found": None,
            "validation_state": None,
            "message": "C2PA verification could not be completed."
        }
