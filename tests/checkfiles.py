import os, struct, sys, math
root = sys.argv[1]
bad = 0
for dp, dn, fn in os.walk(root):
    for f in sorted(fn):
        p = os.path.join(dp, f); rel = os.path.relpath(p, root)
        b = open(p, 'rb').read()
        if b[:4] == b'RIFF':
            assert b[8:12] == b'WAVE'
            o = 12; chunks = {}
            while o + 8 <= len(b):
                cid = b[o:o+4].decode('latin1'); sz = struct.unpack('<I', b[o+4:o+8])[0]
                chunks[cid] = (o + 8, sz); o += 8 + sz + (sz & 1)
            ok_len = (o == len(b)) and struct.unpack('<I', b[4:8])[0] == len(b) - 8
            fo, _ = chunks['fmt ']
            tag, nch, sr, _, align, bits = struct.unpack('<HHIIHH', b[fo:fo+16])
            do, dsz = chunks['data']
            frames = dsz // align
            # decode first/last frames + rms on channel 0
            def samp(i):
                q = do + i * align
                if bits == 16: return struct.unpack('<h', b[q:q+2])[0] / 32768
                if bits == 24: v = int.from_bytes(b[q:q+3], 'little', signed=True); return v / 8388608
                return struct.unpack('<f', b[q:q+4])[0]
            step = max(1, frames // 20000)
            vals = [samp(i) for i in range(0, frames, step)]
            rms = math.sqrt(sum(v*v for v in vals) / max(1, len(vals)))
            avgstep = sum(abs(samp(i) - samp(i-1)) for i in range(1, min(frames, 4000))) / max(1, min(frames, 4000) - 1)
            seam = abs(samp(0) - samp(frames - 1))
            info = f"{bits}-bit {sr} Hz {nch}ch {frames/sr:.3f}s rms {rms:.3f}"
            if 'acid' in chunks:
                ao, _ = chunks['acid']
                beats = struct.unpack('<I', b[ao+12:ao+16])[0]; tempo = struct.unpack('<f', b[ao+20:ao+24])[0]
                info += f" | acid {tempo:.2f} BPM {beats} beats"
                expect = beats * 60 / tempo
                if abs(expect - frames / sr) > 0.002: info += " LENGTH-MISMATCH"; bad += 1
            if 'smpl' in chunks:
                so, _ = chunks['smpl']; end = struct.unpack('<I', b[so+48:so+52])[0]
                if end != frames - 1: info += " SMPL-BAD"; bad += 1
            if 'LIST' in chunks:
                lo, lsz = chunks['LIST']; txt = b[lo:lo+lsz]
                i = txt.find(b'ICMT')
                if i >= 0:
                    n = struct.unpack('<I', txt[i+4:i+8])[0]; info += " | " + txt[i+8:i+8+n].rstrip(b'\0').decode()[:90]
            if 'acid' in chunks: info += f" | seam {seam:.4f} (avg step {avgstep:.4f})"
            if not ok_len or rms < 0.003: info += " BAD"; bad += 1
            print(f"{rel}\n    {info}")
        elif b[:4] == b'MThd':
            trk = b.find(b'MTrk'); n = struct.unpack('>I', b[trk+4:trk+8])[0]
            print(f"{rel}\n    MIDI fmt {struct.unpack('>H', b[8:10])[0]} ppq {struct.unpack('>H', b[12:14])[0]} track {n} bytes {'OK' if trk + 8 + n == len(b) else 'BAD'}")
        else:
            print(f"{rel}\n    text: " + b.decode()[:400].replace('\n', ' / '))
print('BAD:', bad)
sys.exit(1 if bad else 0)
