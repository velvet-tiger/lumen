/**
 * Leaves the app for another address, such as an MCP client's redirect URI
 * after consent. An object, so a test can replace `assign` without a real
 * navigation, which jsdom does not do.
 */
export const browserNavigation = {
  assign: (url: string): void => {
    window.location.assign(url)
  },
}
