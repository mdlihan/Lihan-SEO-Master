// ===== ছবির ভেতরে Title / Description / Keywords বসানো (XMP + IPTC) =====
(() => {
    const enc = new TextEncoder();
    const HEAD_BYTES = 4 * 1024 * 1024;

    const TABLE = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
        return t;
    })();
    const crcStep = (crc, buf) => { for (let i = 0; i < buf.length; i++) crc = TABLE[(crc ^ buf[i]) & 255] ^ (crc >>> 8); return crc; };
    const crcOf = (buf) => (crcStep(0xFFFFFFFF, buf) ^ 0xFFFFFFFF) >>> 0;

    async function crcOfBlob(blob) {
        let crc = 0xFFFFFFFF;
        const STEP = 4 * 1024 * 1024;
        for (let at = 0; at < blob.size; at += STEP) crc = crcStep(crc, new Uint8Array(await blob.slice(at, at + STEP).arrayBuffer()));
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    const u16 = (n) => [(n >> 8) & 255, n & 255];
    const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const bytes = (...parts) => Uint8Array.from(parts.flatMap(p => Array.from(p)));
    const concat = (arrays) => {
        const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
        let at = 0;
        arrays.forEach(a => { out.set(a, at); at += a.length; });
        return out;
    };
    const ascii = (s) => Uint8Array.from(s, c => c.charCodeAt(0));
    const same = (buf, at, text) => text.length + at <= buf.length && [...text].every((c, i) => buf[at + i] === c.charCodeAt(0));
    const esc = (s) => String(s || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function buildXmp({ title, description, tags }) {
        const alt = (tag, text) => text ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${esc(text)}</rdf:li></rdf:Alt></${tag}>` : '';
        const subject = tags.length ? `<dc:subject><rdf:Bag>${tags.map(t => `<rdf:li>${esc(t)}</rdf:li>`).join('')}</rdf:Bag></dc:subject>` : '';
        const headline = title ? `<photoshop:Headline>${esc(title)}</photoshop:Headline>` : '';
        return enc.encode(`<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">${alt('dc:title', title)}${alt('dc:description', description)}${subject}${headline}</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end="w"?>`);
    }

    // বাইট সীমা পেরোলে অক্ষরের মাঝখানে না কেটে ছাঁটা
    function clip(text, max) {
        let out = enc.encode(text);
        while (out.length > max) { text = text.slice(0, -1); out = enc.encode(text); }
        return out;
    }

    function buildIptc({ title, description, tags }) {
        const set = (tag, data) => bytes([0x1C, 2, tag], u16(data.length), data);
        const parts = [bytes([0x1C, 1, 90], u16(3), [0x1B, 0x25, 0x47])]; // UTF-8
        parts.push(bytes([0x1C, 2, 0], u16(2), [0, 4]));
        if (title) parts.push(set(5, clip(title, 2000)));
        tags.forEach(t => parts.push(set(25, clip(t, 64))));
        if (description) parts.push(set(120, clip(description, 2000)));
        const data = concat(parts);
        const resource = concat([ascii('8BIM'), bytes([0x04, 0x04, 0, 0], u32(data.length)), data, data.length % 2 ? bytes([0]) : new Uint8Array(0)]);
        const payload = concat([ascii('Photoshop 3.0\0'), resource]);
        return concat([bytes([0xFF, 0xED], u16(payload.length + 2)), payload]);
    }

    async function embedJpeg(file, meta) {
        const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
        if (head[0] !== 0xFF || head[1] !== 0xD8) return null;
        const segs = [];
        let pos = 2, sos = -1;
        while (pos + 4 <= head.length) {
            if (head[pos] !== 0xFF) return null;
            const m = head[pos + 1];
            if (m === 0xFF) { pos++; continue; }
            if (m === 0xDA) { sos = pos; break; }
            if (m === 0x01 || (m >= 0xD0 && m <= 0xD9)) { segs.push({ m, start: pos, end: pos + 2 }); pos += 2; continue; }
            const end = pos + 2 + ((head[pos + 2] << 8) | head[pos + 3]);
            if (end > head.length) return null;
            segs.push({ m, start: pos, end });
            pos = end;
        }
        if (sos < 0) return null;

        const kind = (s) => s.m === 0xE0 ? 'jfif'
            : s.m === 0xE1 && same(head, s.start + 4, 'Exif\0\0') ? 'exif'
            : s.m === 0xE1 && (same(head, s.start + 4, 'http://ns.adobe.com/xap/1.0/\0') || same(head, s.start + 4, 'http://ns.adobe.com/xmp/extension/\0')) ? 'xmp'
            : s.m === 0xED && same(head, s.start + 4, 'Photoshop 3.0\0') ? 'ps' : 'other';

        const xmp = buildXmp(meta);
        const xmpPayload = concat([ascii('http://ns.adobe.com/xap/1.0/\0'), xmp]);
        if (xmpPayload.length + 2 > 65535) return null;
        const fresh = [concat([bytes([0xFF, 0xE1], u16(xmpPayload.length + 2)), xmpPayload]), buildIptc(meta)];

        const out = [head.slice(0, 2)];
        let inserted = false;
        for (const s of segs) {
            const k = kind(s);
            if (k === 'xmp' || k === 'ps') continue;
            if (!inserted && k !== 'jfif' && k !== 'exif') { out.push(...fresh); inserted = true; }
            out.push(head.slice(s.start, s.end));
        }
        if (!inserted) out.push(...fresh);
        out.push(file.slice(sos));
        return new Blob(out, { type: file.type || 'image/jpeg' });
    }

    async function embedPng(file, meta) {
        const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
        const view = new DataView(head.buffer);
        const chunk = (type, data) => {
            const body = concat([ascii(type), data]);
            return concat([bytes(u32(data.length)), body, bytes(u32(crcOf(body)))]);
        };
        const text = concat([ascii('XML:com.adobe.xmp'), bytes([0, 0, 0, 0, 0]), buildXmp(meta)]);
        const out = [head.slice(0, 8)];
        let pos = 8, idat = -1, first = true;
        while (pos + 12 <= head.length) {
            const len = view.getUint32(pos);
            const type = String.fromCharCode(...head.slice(pos + 4, pos + 8));
            if (type === 'IDAT') { idat = pos; break; }
            const total = 12 + len;
            if (pos + total > head.length) return null;
            const isOldXmp = type === 'iTXt' && same(head, pos + 8, 'XML:com.adobe.xmp\0');
            if (!isOldXmp) out.push(head.slice(pos, pos + total));
            if (first) { out.push(chunk('iTXt', text)); first = false; }
            pos += total;
        }
        if (idat < 0) return null;
        out.push(file.slice(idat));
        return new Blob(out, { type: 'image/png' });
    }

    // সফল হলে নতুন Blob, সমর্থিত না হলে null (তখন ফাইল যেমন আছে তেমনই থাকবে)
    async function embedMetadata(file, seo) {
        const meta = { title: seo.title || '', description: seo.description || '', tags: (seo.tags || []).map(String).filter(Boolean) };
        try {
            const sig = new Uint8Array(await file.slice(0, 8).arrayBuffer());
            if (sig[0] === 0xFF && sig[1] === 0xD8) return await embedJpeg(file, meta);
            if (sig[0] === 0x89 && same(sig, 1, 'PNG')) return await embedPng(file, meta);
        } catch (e) { console.error('Metadata error', e); }
        return null;
    }

    // ===== ZIP (compression ছাড়া, তাই দ্রুত আর memory কম লাগে) =====
    const dosTime = () => { const d = new Date(); return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]; };
    const le16 = (n) => [n & 255, (n >> 8) & 255];
    const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

    const le64 = (n) => [...le32(n % 4294967296), ...le32(Math.floor(n / 4294967296))];
    const cfg = { limit: 0xFFFFFFFF }; // এর বেশি হলে ZIP64 (টেস্টের জন্য বদলানো যায়)

    async function makeZip(entries) {
        const [time, date] = dosTime();
        const body = [], central = [];
        let offset = 0;
        for (const { name, blob } of entries) {
            const nameBytes = enc.encode(name);
            const crc = await crcOfBlob(blob);
            const bigSize = blob.size >= cfg.limit, bigOffset = offset >= cfg.limit;
            const size32 = bigSize ? 0xFFFFFFFF : blob.size;
            const version = bigSize || bigOffset ? 45 : 20;

            const localExtra = bigSize ? bytes(le16(1), le16(16), le64(blob.size), le64(blob.size)) : new Uint8Array(0);
            const common = (extraLen) => [le16(version), le16(0x0800), le16(0), le16(time), le16(date), le32(crc), le32(size32), le32(size32), le16(nameBytes.length), le16(extraLen)];
            const local = concat([bytes(le32(0x04034b50), ...common(localExtra.length)), nameBytes, localExtra]);

            const fields = [];
            if (bigSize) fields.push(...le64(blob.size), ...le64(blob.size));
            if (bigOffset) fields.push(...le64(offset));
            const centralExtra = fields.length ? bytes(le16(1), le16(fields.length), fields) : new Uint8Array(0);
            central.push(concat([bytes(le32(0x02014b50), le16(version), ...common(centralExtra.length), le16(0), le16(0), le16(0), le32(0), le32(bigOffset ? 0xFFFFFFFF : offset)), nameBytes, centralExtra]));

            body.push(local, blob);
            offset += local.length + blob.size;
        }
        const dir = concat(central);
        const tail = [];
        const bigEnd = offset >= cfg.limit || entries.length >= 0xFFFF;
        if (bigEnd) {
            tail.push(bytes(le32(0x06064b50), le64(44), le16(45), le16(45), le32(0), le32(0), le64(entries.length), le64(entries.length), le64(dir.length), le64(offset)));
            tail.push(bytes(le32(0x07064b50), le32(0), le64(offset + dir.length), le32(1)));
        }
        const count = bigEnd ? 0xFFFF : entries.length;
        tail.push(bytes(le32(0x06054b50), le16(0), le16(0), le16(count), le16(count), le32(bigEnd ? 0xFFFFFFFF : dir.length), le32(bigEnd ? 0xFFFFFFFF : offset), le16(0)));
        return new Blob([...body, dir, ...tail], { type: 'application/zip' });
    }

    window.LihanMeta = { embedMetadata, makeZip, cfg };
    if (typeof module !== 'undefined') module.exports = window.LihanMeta;
})();
