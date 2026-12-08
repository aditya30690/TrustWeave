
import contextlib
import json
import sys
import traceback

from app.voiceguard_inference import VoiceGuard


def send_response(data):
    sys.stdout.write(json.dumps(data) + "\n")
    sys.stdout.flush()


def main():
    print("Starting VoiceGuard worker...", file=sys.stderr, flush=True)

    try:
        # Keep model-loading messages away from the JSON output.
        with contextlib.redirect_stdout(sys.stderr):
            detector = VoiceGuard()

        print("VoiceGuard worker ready.", file=sys.stderr, flush=True)
    except Exception as error:
        print(f"Model loading failed: {error}", file=sys.stderr, flush=True)
        return 1

    for line in sys.stdin:
        try:
            request = json.loads(line)
            request_id = request.get("id")

            if request.get("action") == "ping":
                send_response({
                    "id": request_id,
                    "status": "ready",
                    "device": str(detector.device)
                })
                continue

            audio_path = request.get("path")

            if not audio_path:
                raise ValueError("Audio file path is missing.")

            with contextlib.redirect_stdout(sys.stderr):
                result = detector.predict(audio_path)

            send_response({
                "id": request_id,
                "status": "ok",
                "prediction": result["prediction"],
                "bonafide_score": result["bonafide_score"],
                "spoof_score": result["spoof_score"],
                "device": result["device"]
            })

        except Exception as error:
            print(f"Voice analysis error: {error}", file=sys.stderr, flush=True)

            send_response({
                "id": request.get("id") if isinstance(request, dict) else None,
                "status": "error",
                "error": str(error)
            })

    print("VoiceGuard worker stopped.", file=sys.stderr, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
