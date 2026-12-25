#!/usr/bin/env python3
"""Minimal BSDIFF40 binary patcher using Python 3 stdlib (bz2 + struct).

Used by deploy.yml to reconstruct fbif-api in isolated staging from a ~300 KB
bsdiff delta instead of uploading 5-6 MB over throttled cross-border SSH.
The caller always verifies SHA-256 and falls back to rsync on any error.
"""
import bz2
import struct
import sys


def offtin(buf: bytes) -> int:
    val = struct.unpack("<Q", buf)[0]
    if val & (1 << 63):
        return -(val & ((1 << 63) - 1))
    return val


def bspatch(old_data: bytes, patch_data: bytes) -> bytes:
    if len(patch_data) < 32 or patch_data[:8] != b"BSDIFF40":
        raise ValueError("invalid BSDIFF40 header")
    ctrl_len = offtin(patch_data[8:16])
    diff_len = offtin(patch_data[16:24])
    new_size = offtin(patch_data[24:32])
    if ctrl_len < 0 or diff_len < 0 or new_size < 0:
        raise ValueError("corrupt BSDIFF40 header lengths")
    if 32 + ctrl_len + diff_len > len(patch_data):
        raise ValueError("truncated BSDIFF40 patch")

    ctrl_buf = bz2.decompress(patch_data[32 : 32 + ctrl_len])
    diff_buf = bz2.decompress(patch_data[32 + ctrl_len : 32 + ctrl_len + diff_len])
    extra_buf = bz2.decompress(patch_data[32 + ctrl_len + diff_len :])

    out = bytearray(new_size)
    old_len = len(old_data)
    old_pos = 0
    new_pos = 0
    ctrl_pos = 0
    diff_pos = 0
    extra_pos = 0

    while new_pos < new_size:
        if ctrl_pos + 24 > len(ctrl_buf):
            raise ValueError("truncated control stream")
        add_len = offtin(ctrl_buf[ctrl_pos : ctrl_pos + 8])
        copy_len = offtin(ctrl_buf[ctrl_pos + 8 : ctrl_pos + 16])
        seek_off = offtin(ctrl_buf[ctrl_pos + 16 : ctrl_pos + 24])
        ctrl_pos += 24

        if add_len < 0 or copy_len < 0:
            raise ValueError("negative block length in control stream")
        if new_pos + add_len > new_size or diff_pos + add_len > len(diff_buf):
            raise ValueError("diff block out of bounds")

        # Fast path: most bsdiff diff blocks are 0-bytes (verbatim matches);
        # copy unchanged 4 KiB chunks at C speed instead of Python byte loops.
        rem = add_len
        n_off = new_pos
        o_off = old_pos
        d_off = diff_pos
        while rem > 0:
            step = 4096 if rem > 4096 else rem
            d_chunk = diff_buf[d_off : d_off + step]
            if o_off >= 0 and o_off + step <= old_len:
                if not any(d_chunk):
                    out[n_off : n_off + step] = old_data[o_off : o_off + step]
                else:
                    o_chunk = old_data[o_off : o_off + step]
                    out[n_off : n_off + step] = bytes((a + b) & 0xFF for a, b in zip(d_chunk, o_chunk))
            else:
                for i in range(step):
                    op = o_off + i
                    ob = old_data[op] if 0 <= op < old_len else 0
                    out[n_off + i] = (d_chunk[i] + ob) & 0xFF
            n_off += step
            o_off += step
            d_off += step
            rem -= step
        new_pos += add_len
        old_pos += add_len
        diff_pos += add_len

        if new_pos + copy_len > new_size or extra_pos + copy_len > len(extra_buf):
            raise ValueError("extra block out of bounds")
        out[new_pos : new_pos + copy_len] = extra_buf[extra_pos : extra_pos + copy_len]
        new_pos += copy_len
        extra_pos += copy_len
        old_pos += seek_off

    return bytes(out)


def main() -> None:
    if len(sys.argv) != 4:
        sys.stderr.write("usage: bspatch.py <oldfile> <newfile> <patchfile>\n")
        sys.exit(2)
    old_path, new_path, patch_path = sys.argv[1], sys.argv[2], sys.argv[3]
    with open(old_path, "rb") as f:
        old_data = f.read()
    with open(patch_path, "rb") as f:
        patch_data = f.read()
    patched = bspatch(old_data, patch_data)
    with open(new_path, "wb") as f:
        f.write(patched)


if __name__ == "__main__":
    main()
