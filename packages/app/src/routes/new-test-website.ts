/** Bare public hosts use HTTPS; loopback development sites use HTTP. */
export function parseWebsiteAddress(value: string): { address: string; issue?: string } {
  const invalid = {
    address: "",
    issue: "Enter a website address like shop.example.com or localhost:3000.",
  };
  const trimmed = value.trim();
  if (!trimmed) return value ? invalid : { address: "" };
  try {
    const explicitProtocol = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed);
    const url = new URL(explicitProtocol ? trimmed : `https://${trimmed}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return invalid;
    if (url.username || url.password) {
      return { address: "", issue: "Remove the username and password from the website address." };
    }
    const loopback =
      url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/u.test(url.hostname);
    if (!explicitProtocol && !url.hostname.includes(".") && !loopback) return invalid;
    // Parsing as HTTPS first drops an explicit :443. Reparse the original address.
    return {
      address: (!explicitProtocol && loopback ? new URL(`http://${trimmed}`) : url).toString(),
    };
  } catch {
    return invalid;
  }
}

export function websiteAddress(value: string): string {
  return parseWebsiteAddress(value).address;
}

export function websiteHost(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}
