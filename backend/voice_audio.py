"""Validate the actual audio bytes before forwarding them to Cohere."""

import io
import struct
import wave

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_MULTIPART_BYTES = 3 * 1024 * 1024
SAMPLE_RATE = 16_000
MAX_SECONDS = 45
# Allow one tenth of a second for the browser's asynchronous stop and flush.
STOP_TOLERANCE = 0.1


def wav_duration(data: bytes, max_seconds: int) -> float:
    """Accept complete RIFF/WAVE mono PCM with signed 16-bit samples at 16 kHz."""
    if len(data) < 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("Upload a PCM WAV recording.")
    if struct.unpack_from("<I", data, 4)[0] + 8 != len(data):
        raise ValueError("The WAV length does not match its header.")

    cursor, formats, payloads = 12, [], []
    while cursor + 8 <= len(data):
        kind, size = struct.unpack_from("<4sI", data, cursor)
        start = cursor + 8
        cursor = start + size + (size % 2)
        if cursor > len(data):
            raise ValueError("The WAV contains a truncated chunk.")
        if kind == b"fmt ":
            formats.append(data[start:start + min(size, 16)])
        elif kind == b"data":
            payloads.append(size)

    if cursor != len(data) or len(formats) != 1 or len(payloads) != 1 or len(formats[0]) != 16:
        raise ValueError("The WAV must contain one complete format and sample chunk.")
    if struct.unpack("<HHIIHH", formats[0]) != (1, 1, SAMPLE_RATE, SAMPLE_RATE * 2, 2, 16):
        raise ValueError("The WAV must use uncompressed mono 16-bit PCM at 16 kHz.")

    size = payloads[0]
    if not size or size % 2:
        raise ValueError("The WAV contains no complete audio samples.")
    duration = size / (2 * SAMPLE_RATE)
    if duration > max_seconds + STOP_TOLERANCE:
        raise ValueError(f"Limit voice recordings to {max_seconds} seconds.")
    try:
        with wave.open(io.BytesIO(data), "rb") as audio:
            if audio.getnframes() * 2 != size or len(audio.readframes(audio.getnframes())) != size:
                raise ValueError("The WAV sample payload is incomplete.")
    except (EOFError, wave.Error) as exc:
        raise ValueError("The WAV format is malformed.") from exc
    return duration
