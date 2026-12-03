import datetime as dt
import json
import time

import requests
from bs4 import BeautifulSoup

URLS = [
    "https://sflatransport.com/kiduyuTv_providers/api/health",
    "https://sflatransport.com/kiduyuTv_providers/api/providers",
    "https://sflatransport.com/kiduyuTv_providers/api/streams/titan/movie/550"
    "?token=0a965c3877cd30510c014d81a5d400536a99bc65831d7af57caf479915d57186",
]
WAIT_SECONDS = 5
MAX_ATTEMPTS = 3
VERIFY_TEXT = "Please wait while your request is being verified"

# Cookies the server doesn't hand out automatically (e.g. a login "session").
# Cookies the server sets itself (like the verification one) are picked up
# automatically by the requests.Session and replace anything listed here.
STATIC_COOKIES = (
)

# Optional: read cookies straight from Chrome on THIS computer (your own
# logged-in browser). Needs: pip install browser-cookie3
USE_LOCAL_CHROME_COOKIES = False

BASE_HEADERS = {
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,"
        "application/signed-exchange;v=b3;q=0.7"
    ),
    # requests can't always decode br/zstd, so only ask for gzip/deflate.
    "Accept-Encoding": "gzip, deflate",
    "Accept-Language": "en-US,en;q=0.9,fr-FR;q=0.8,fr;q=0.7",
    "Cache-Control": "no-cache",
    "Dnt": "1",
    "Pragma": "no-cache",
    "Priority": "u=0, i",
    "Sec-Ch-Ua": '"Google Chrome";v="155", "Chromium";v="155", "Not(A:Brand";v="24"',
    "Sec-Ch-Ua-Mobile": "?1",
    "Sec-Ch-Ua-Platform": '"Android"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "same-origin",
    "Upgrade-Insecure-Requests": "1",
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36"
    ),
}


# ---------------------------------------------------------------- cookies ---
def parse_cookie_string(cookie_str):
    """'a=1; b=2;' -> {'a': '1', 'b': '2'}"""
    out = {}
    for part in cookie_str.split(";"):
        part = part.strip()
        if "=" in part:
            name, value = part.split("=", 1)
            out[name.strip()] = value.strip()
    return out


def build_session():
    session = requests.Session()  # keeps any Set-Cookie the server sends
    session.headers.update(BASE_HEADERS)
    
    print(session.headers)  # Print the session headers for debugging

    for name, value in parse_cookie_string(STATIC_COOKIES).items():
        session.cookies.set(name, value, domain="sflatransport.com", path="/")

    if USE_LOCAL_CHROME_COOKIES:
        try:
            import browser_cookie3

            jar = browser_cookie3.chrome(domain_name="sflatransport.com")
            for c in jar:
                session.cookies.set(c.name, c.value, domain=c.domain, path=c.path)
            print(f"Loaded {len(jar)} cookies from local Chrome.")
        except ImportError:
            print("browser-cookie3 isn't installed: pip install browser-cookie3")
        except Exception as e:
            print(f"Couldn't read Chrome cookies: {e}")

    return session


def show_cookies(session, title="Cookies in session"):
    print(f"  {title}:")
    if not len(session.cookies):
        print("    (none)")
    for c in session.cookies:
        if c.expires:
            when = dt.datetime.fromtimestamp(c.expires, dt.timezone.utc).strftime(
                "%Y-%m-%d %H:%M UTC"
            )
        else:
            when = "session cookie"
        print(f"    {c.name}  (expires: {when})")


# ----------------------------------------------------------------- parsing ---
def parse(raw):
    """Parse with BeautifulSoup. Returns (soup, text); JSON bodies (plain or
    wrapped in <pre>) come back pretty-printed. The returned soup is untouched."""
    soup = BeautifulSoup(raw, "html.parser")

    try:
        return soup, json.dumps(json.loads(raw), indent=2)
    except ValueError:
        pass

    pre = soup.find("pre")
    candidate = pre.get_text() if pre else soup.get_text(strip=True)
    try:
        return soup, json.dumps(json.loads(candidate), indent=2)
    except ValueError:
        pass

    clean = BeautifulSoup(raw, "html.parser")
    for tag in clean(["script", "style", "noscript"]):
        tag.decompose()
    return soup, clean.get_text(separator="\n", strip=True)


def explain_verification_page(soup):
    """Print clues about how the verification page works (found with bs4)."""
    print("  --- verification page clues ---")
    for meta in soup.find_all("meta", attrs={"http-equiv": True}):
        if meta["http-equiv"].lower() == "refresh":
            print(f"  meta refresh: {meta.get('content')}")
    for script in soup.find_all("script"):
        if script.get("src"):
            print(f"  external script: {script['src']}")
        elif script.string and script.string.strip():
            snippet = " ".join(script.string.split())[:400]
            print(f"  inline script: {snippet}")
    for form in soup.find_all("form"):
        print(f"  form: action={form.get('action')} method={form.get('method')}")


# ----------------------------------------------------------------- fetching ---
def fetch(session, url):
    """GET the URL. If the server answers with the verification page, wait and
    try again with the same session (cookies set by the server are re-sent)."""
    headers = {"Referer": url}
    soup = text = None

    for attempt in range(1, MAX_ATTEMPTS + 1):
        print(f"  Attempt {attempt}/{MAX_ATTEMPTS}: sending request...")
        resp = session.get(url, headers=headers, timeout=30)
        print(f"  Status: {resp.status_code}")
        soup, text = parse(resp.text)

        if VERIFY_TEXT not in text:
            return soup, text, True

        print(f"  Verification page. Waiting {WAIT_SECONDS} seconds...")
        time.sleep(WAIT_SECONDS)

    return soup, text, False


# --------------------------------------------------------------------- main ---
def main():
    session = build_session()
    show_cookies(session, "Starting cookies")

    for i, url in enumerate(URLS, start=1):
        print(f"\n===== [{i}/{len(URLS)}] {url} =====")

        try:
            soup, text, ok = fetch(session, url)
        except requests.RequestException as e:
            print(f"  Request failed: {e}")
            continue

        show_cookies(session)

        if not ok:
            print("  Still on the verification page after all attempts.")
            explain_verification_page(soup)
            continue

        title = soup.title.get_text(strip=True) if soup.title else None
        if title:
            print(f"  Page title: {title}")

        print("\n----- RESULT -----")
        print(text)

        links = [a["href"] for a in soup.find_all("a", href=True)]
        if links:
            print("\n----- LINKS -----")
            for link in links:
                print(link)


if __name__ == "__main__":
    main()