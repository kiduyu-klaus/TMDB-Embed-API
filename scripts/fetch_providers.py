import json
import time
import requests

URLS = [
    "https://sflatransport.com/kiduyuTv_providers/api/health"
    # "https://sflatransport.com/kiduyuTv_providers/api/providers",
    # "https://sflatransport.com/kiduyuTv_providers/api/streams/titan/movie/550"
    # "?token=0a965c3877cd30510c014d81a5d400536a99bc65831d7af57caf479915d57186",
]
WAIT_SECONDS = 5
VERIFY_TEXT = "Please wait while your request is being verified"

# Headers copied from the browser's request (pseudo-headers like :authority,
# :method, :path and :scheme are set by requests itself, so they're left out).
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
    "Cookie": (
        "perf_dv6Tr4n=1; "
        "session=eyJ1Ijoia2lkdXl1dHYiLCJleHAiOjE3OTIzMjMyOTA3OTB9.BZJjgC7KrYcNiW8JMuLaK9A92ugL5zyoYE-OR8qhssw; "
        "wssplashchk=8ca2b698f776b047f4c04a085eb925eac46595a8.1792288512.1;"
    ),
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


def fetch_with_requests(session, url):
    """Request the URL, wait, then request again with the same session."""
    headers = {"Referer": url}

    print("  Sending first request...")
    first = session.get(url, headers=headers, timeout=30)
    print(f"  First response status: {first.status_code}")
    
    print(first.text)  # Print the first response text for debugging

    print(f"  Waiting {WAIT_SECONDS} seconds...")
    time.sleep(WAIT_SECONDS)

    print("  Sending second request...")
    second = session.get(url, headers=headers, timeout=30)
    print(f"  Second response status: {second.status_code}")
    return second.text


def fetch_with_browser(url):
    """Fallback: load the URL in a headless browser, which runs the page's
    JavaScript. Needs: pip install playwright && playwright install chromium"""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(
            user_agent=BASE_HEADERS["User-Agent"],
            extra_http_headers={
                "Cookie": BASE_HEADERS["Cookie"],
                "Accept-Language": BASE_HEADERS["Accept-Language"],
            },
        )
        page.goto(url, wait_until="domcontentloaded", timeout=30000)
        print(f"  Waiting {WAIT_SECONDS} seconds in browser...")
        page.wait_for_timeout(WAIT_SECONDS * 1000)
        content = page.inner_text("body")
        browser.close()
        return content


def pretty(text):
    """Pretty-print JSON if the body is JSON, otherwise return it unchanged."""
    try:
        return json.dumps(json.loads(text), indent=2)
    except ValueError:
        return text


def main():
    session = requests.Session()
    session.headers.update(BASE_HEADERS)

    for i, url in enumerate(URLS, start=1):
        print(f"\n===== [{i}/{len(URLS)}] {url} =====")

        try:
            result = fetch_with_requests(session, url)
        except requests.RequestException as e:
            print(f"  Request failed: {e}")
            continue

        if VERIFY_TEXT in result:
            print("  Still on the verification page (it likely needs JavaScript).")
            print("  Trying headless browser instead...")
            try:
                result = fetch_with_browser(url)
            except ImportError:
                print("  Playwright isn't installed. Run:")
                print("    pip install playwright && playwright install chromium")
                continue
            except Exception as e:
                print(f"  Browser fetch failed: {e}")
                continue

        print("\n----- RESULT -----")
        print(pretty(result))


if __name__ == "__main__":
    main()