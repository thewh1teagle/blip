/** The page behind the pairing QR. The key is after the "#", which browsers never send, and nothing here loads or reports anything. */
export function page(apk: string): Response {
  const link = /^https:\/\/[^"<>\s]+$/.test(apk) ? `<a class="main" id="get" href="${apk}">Get the app</a>` : "";
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Pair with Blip</title>
<style>
body{font:17px/1.5 system-ui;max-width:26rem;margin:12vh auto;padding:0 1.25rem;background:#fff;color:#16181d}
a{display:block;padding:.9rem;margin:.75rem 0;border-radius:.75rem;text-align:center;text-decoration:none;border:1px solid #16181d;color:inherit}
.main{background:#16181d;color:#fff}
@media(prefers-color-scheme:dark){body{background:#101216;color:#eceef2}a{border-color:#eceef2}.main{background:#eceef2;color:#101216}}
</style>
<h1>Pair with Blip</h1>
<p>Install the app, then come back here and open it, or scan the same code from inside the app.</p>
${link}<a id="open" href="#">Open Blip</a>
<script>document.getElementById("open").href="blip://pair"+location.hash</script>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
