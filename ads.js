/* ---------------------------------------------------------------------------
   Self-hosted ad manifest for the review panel.

   GENERATED FILE - written by tools/import_ads.py. Do not hand-edit; re-run the
   importer instead. You give it a folder of master video files named with the
   ad id; it encodes the MP4s and posters into /video/ and rewrites this file.

   Shape: YouTube id -> { "1080": "/video/<name>-1080.mp4",
                          "720":  "/video/<name>-720.mp4",
                          "480":  "/video/<name>-480.mp4",
                          "poster": "/video/<name>.jpg",
                          "duration": <seconds> }

   Only one rendition is required. Any ad id that is NOT listed here keeps
   playing through the YouTube embed exactly as before, so an empty map is a
   perfectly valid, fully working manifest.
   --------------------------------------------------------------------------- */
window.LOCAL_ADS = {};
