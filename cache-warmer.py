import json
import subprocess
import time

def read_json_file(file_path):
    with open(file_path, 'r') as file:
        return json.load(file)

def curl_request(url):
    if not isinstance(url, str):
        return "Error: expected a URL string"

    try:
        # Use GET to populate the cache and follow redirects after a source upload.
        result = subprocess.run(
            [
                'curl', '-s', '-S', '-L',
                '--connect-timeout', '5', '--max-time', '30',
                '-o', '/dev/null', '-w', '%{http_code}', '--', url,
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        status_code = result.stdout.strip()
        return f"Status Code: {status_code}"
    except subprocess.CalledProcessError as e:
        detail = (e.stderr or '').strip() or f"exit code {e.returncode}"
        return f"Curl Error: {detail}"
    except (OSError, ValueError) as e:
        return f"Error: {str(e)}"

def main():
    json_file = 'file_paths.json'
    urls = read_json_file(json_file)
    
    print(f"Found {len(urls)} URLs in {json_file}")
    print("Starting requests...\n")
    
    for i, url in enumerate(urls, 1):
        print(f"Request {i}/{len(urls)}: {url}")
        status = curl_request(url)
        print(f"Response: {status}\n")
        
        # Add a small delay to avoid overwhelming the server
        time.sleep(1)
    
    print("All requests completed.")

if __name__ == "__main__":
    main()
