/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-5ccb27be'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "868ecc6befdad475367f0141b19bea98"
  }, {
    "url": "pwa-512x512.png",
    "revision": "9e2fb36f62bc4ae2e7f05d74376a99fd"
  }, {
    "url": "pwa-192x192.png",
    "revision": "365337cede6fc0e7cacd085c59d67e95"
  }, {
    "url": "index.html",
    "revision": "47a770c49c5bd20c5a15db0b5511cb76"
  }, {
    "url": "icon.svg",
    "revision": "559cda68b5138776cc87071c38117aa5"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "61096e40edfd398827b343b3dc397cf0"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/vendor-ui-wroyqPZM.js",
    "revision": null
  }, {
    "url": "assets/vendor-react-BCaADYZ2.js",
    "revision": null
  }, {
    "url": "assets/rolldown-runtime-DRW34idl.js",
    "revision": null
  }, {
    "url": "assets/index-HHa4V4Kb.js",
    "revision": null
  }, {
    "url": "assets/index-BKnU7Jjh.css",
    "revision": null
  }, {
    "url": "assets/hls-DcTlgDcS.js",
    "revision": null
  }, {
    "url": "assets/catalog-data-HfQle2xH.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "61096e40edfd398827b343b3dc397cf0"
  }, {
    "url": "icon.svg",
    "revision": "559cda68b5138776cc87071c38117aa5"
  }, {
    "url": "manifest.webmanifest",
    "revision": "5a72004c7581aff86b4599328c94886e"
  }, {
    "url": "pwa-192x192.png",
    "revision": "365337cede6fc0e7cacd085c59d67e95"
  }, {
    "url": "pwa-512x512.png",
    "revision": "9e2fb36f62bc4ae2e7f05d74376a99fd"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api\//, /^\/ws\//]
  }));
  workbox.registerRoute(/\/api\/(youtube|archive|free-movies|peertube|live-hub|ott-shelves|tv-shows|movies|hdplay|hdhub4u|vegamovies|filmyfly).*/i, new workbox.StaleWhileRevalidate({
    "cacheName": "openframe-catalog-api-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 120,
      maxAgeSeconds: 86400
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/image\.tmdb\.org\/.*/i, new workbox.CacheFirst({
    "cacheName": "openframe-tmdb-posters-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 350,
      maxAgeSeconds: 2592000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/i\.ytimg\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "openframe-yt-thumbs-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 250,
      maxAgeSeconds: 1209600
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/archive\.org\/services\/img\/.*/i, new workbox.CacheFirst({
    "cacheName": "openframe-ia-thumbs-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 250,
      maxAgeSeconds: 1209600
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "openframe-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 12,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
