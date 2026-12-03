import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


URL = "https://sflatransport.com/kiduyuTv_providers/api/health"


def get_response() -> None:
    request = Request(URL, headers={"Accept": "application/json, text/plain, */*"})
    try:
        with urlopen(request, timeout=20) as response:
            body = response.read().decode("utf-8", errors="replace")
            print(f"Status: {response.status}")
            print(f"Content-Type: {response.headers.get('Content-Type', 'unknown')}")
            print("Response:")
            print(body)
    except HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        print(f"Status: {error.code}")
        print(f"Content-Type: {error.headers.get('Content-Type', 'unknown')}")
        print("Response:")
        print(body)
    except URLError as error:
        print(f"Request failed: {error.reason}")


if __name__ == "__main__":
    print(f"Requesting {URL}")
    get_response()

    print("Waiting 5 seconds before retrying...")
    time.sleep(5)

    print(f"Requesting {URL} again")
    get_response()
