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
    "revision": "7b604cfb8e023110b4245ee6ae36ed25"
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
    "url": "assets/index-p9Nz2L3F.css",
    "revision": null
  }, {
    "url": "assets/index-BwYq0osk.js",
    "revision": null
  }, {
    "url": "assets/hls-DcTlgDcS.js",
    "revision": null
  }, {
    "url": "assets/aistudio/file_00000000093082119385d13823f76d26_b2e86498.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "61096e40edfd398827b343b3dc397cf0"
  }, {
    "url": "icon.svg",
    "revision": "559cda68b5138776cc87071c38117aa5"
  }, {
    "url": "pwa-192x192.png",
    "revision": "365337cede6fc0e7cacd085c59d67e95"
  }, {
    "url": "pwa-512x512.png",
    "revision": "9e2fb36f62bc4ae2e7f05d74376a99fd"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "868ecc6befdad475367f0141b19bea98"
  }, {
    "url": "manifest.webmanifest",
    "revision": "aff665732d5bbefb4f262b84723fc537"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html")));
  workbox.registerRoute(/\/api\/(youtube|archive|free-movies|peertube|live-hub|ott-shelves|tv-shows).*/i, new workbox.StaleWhileRevalidate({
    "cacheName": "openframe-catalog-api-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 80,
      maxAgeSeconds: 86400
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
