// mcp-pool signs in as pi's public client (https://pi.dev/oauth), as its accounts always did: their refresh tokens are tied
// to it. A pool can register a client of its own with "oauth": { "clientRegistration": "dcr" }.
export const OAUTH_CLIENT = {
  clientName: "pi",
  clientMetadataDocuments: {
    baseUrl: "https://pi.dev/oauth",
    listsRedirectUrl(callbackUrl) {
      if (callbackUrl === undefined) return true;
      const url = URL.parse(callbackUrl);
      return url !== null && url.hostname !== "[::1]" && url.pathname === "/callback";
    },
  },
};
