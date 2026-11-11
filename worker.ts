// Static assets ignore Range headers and always answer 200 with the whole file. Browsers treat a
// video served that way as unseekable: Chrome jumps back to the start on every seek, and Safari
// won't play it at all. So videos run through here, which slices the file and answers 206.

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 200) return asset;

    const headers = new Headers(asset.headers);
    headers.set("Accept-Ranges", "bytes");

    // Send the whole file when there's no range, or when If-Range names a version that's out of date
    const range = request.headers.get("Range");
    const ifRange = request.headers.get("If-Range");
    if (request.method !== "GET" || !range || (ifRange && ifRange !== asset.headers.get("ETag"))) {
      return new Response(asset.body, { status: 200, headers });
    }

    const body = await asset.arrayBuffer();
    const size = body.byteLength;

    // A single range: "bytes=start-end", "bytes=start-", or "bytes=-suffixLength". Anything else,
    // such as several ranges at once, gets the whole file, which the spec allows.
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) return new Response(body, { status: 200, headers });

    let start: number;
    let end: number;

    if (match[1]) {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(match[2]));
      end = size - 1;
    }

    if (start >= size || start > end) {
      headers.set("Content-Range", `bytes */${size}`);
      headers.delete("Content-Length");
      return new Response(null, { status: 416, headers });
    }

    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(body.slice(start, end + 1), { status: 206, headers });
  },
};
