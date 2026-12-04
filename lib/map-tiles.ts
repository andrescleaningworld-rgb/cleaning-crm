// The map pictures (tiles) every Leaflet map in the app uses. One place, so
// all maps load them the same way.
//
// OpenStreetMap blocks tile requests with no Referer ("403 Access blocked:
// App is not following the tile usage policy"). The installed desktop app
// window (PWA) sent none, so every tile on the Map page was blocked. Each
// tile now asks the browser to send the site's address as the Referer
// (strict-origin-when-cross-origin: the site, never the page's path).
//
// The address has no {s} subdomain: OpenStreetMap asks apps to use
// tile.openstreetmap.org directly. Keep the attribution: their policy
// requires it.
//
// Use it as: <TileLayer {...OSM_TILES} />

export const OSM_TILES = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  referrerPolicy: "strict-origin-when-cross-origin",
  maxZoom: 19,
} as const;
