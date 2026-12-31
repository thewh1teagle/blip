/** The page behind the pairing QR. The pairing data is after the "#", which browsers never send. It is taken out of the address at once and kept for this tab, so that it is still here after the app was installed. */
export function page(apk: string): Response {
  const link = /^https:\/\/[^"<>\s]+$/.test(apk) ? `<a class="main" id="get" href="${apk}">Get the app</a>` : "";
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Pair with Blip</title>
<style>
body{font:17px/1.5 system-ui;max-width:26rem;margin:12vh auto;padding:0 1.25rem;background:#fff;color:#16181d}
a{display:block;padding:.9rem;margin:.75rem 0;border-radius:.75rem;text-align:center;text-decoration:none;border:1px solid #16181d;color:inherit}
.main{background:#16181d;color:#fff}
[hidden]{display:none}
@media(prefers-color-scheme:dark){body{background:#101216;color:#eceef2}a{border-color:#eceef2}.main{background:#eceef2;color:#101216}}
</style>
<h1>Pair with Blip</h1>
<p>Install the app, then come back here and open it, or scan the same code from inside the app.</p>
${link && "<p>Android may ask you to allow installs from your browser, and Play Protect may show a warning, because Blip is not from the Play Store.</p>\n"}${link}<a id="open" href="#">Open Blip</a>
<p id="none" hidden>Scan the code on your computer again.</p>
<script>
if(location.hash){sessionStorage.pair=location.hash;history.replaceState(null,"",location.pathname)}
const go=document.getElementById("open"),none=()=>{go.hidden=true;document.getElementById("none").hidden=false};
if(sessionStorage.pair){go.href="blip://pair"+sessionStorage.pair}else none();
</script>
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
