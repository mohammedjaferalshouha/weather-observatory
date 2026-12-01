# البنية والأمان | Architecture and Security

## تدفق البيانات | Data flow

1. يتولى المتصفح عرض الواجهة والبحث والخريطة والإعدادات المحلية.
2. يُطلب المصدر المفتوح مباشرة دون مفتاح خاص.
3. تمر المصادر التي تحتاج مفاتيح عبر دوال الاستضافة.
4. تقرأ الدوال المفاتيح من متغيرات البيئة الخادمية.
5. لا تصل المفاتيح إلى ملفات الواجهة أو حزمة الإنتاج.
6. ترفض الدوال أي طلب لا يحمل Origin أو Referer من المواقع المسموحة (رد 403)، وتخزن الردود 10 دقائق لتقليل استهلاك المفاتيح.

1. The browser renders the interface, search, map, and local preferences.
2. The open provider is requested directly without a private key.
3. Providers that require credentials are accessed through hosting functions.
4. Functions read credentials from server-side environment variables.
5. Keys never enter the client source or production bundle.
6. Functions refuse any request without an Origin or Referer from an allowed site (403) and cache replies for 10 minutes to save provider quota.

## المكونات | Components

- الواجهة الرئيسية: الحالة الحالية والساعات والأيام والتفاصيل.
- البحث: المدن والإحداثيات والمفضلة والسجل.
- مقارنة النماذج: اختيار النماذج والفترة والرسم البياني.
- الخريطة: الإسقاط المسطح والكروي والحقول وطبقات الرصد والبروق ومراكز الضغط، مع تثبيت طلبات الأرصاد الألمانية على آخر دورة نموذج مكتملة.
- الدوال الخادمية: حماية المفاتيح والتحقق من المصادر المسموحة.

- Main interface: current conditions, hourly, daily, and detailed metrics.
- Search: cities, coordinates, favorites, and history.
- Model comparison: model selection, period selection, and charting.
- Map: flat and globe projections, weather fields, observation layers, lightning, and pressure centres, with DWD requests pinned to the latest complete model run. The satellite layer is a browser-side mosaic (src/services/globalSatellite.ts, MapLibre custom protocol satmosaic://): per 512-px tile it fetches only the satellites that can see it (EUMETSAT WMS Meteosat-12 GeoColour and Meteosat-9 IODC natural/IR10.8, JMA Himawari-9 true-colour/B13 XYZ tiles, NASA GIBS GOES-East/West GeoColor WMTS), blends them at seams 106°W/45°W/62°E/92°E/180° with a 4° feather, fades each disc between 74° and 78° view angle so no limb/black edge shows, fills from the nearest satellite, uses IR at night for Meteosat-9/Himawari, at most 6 downloads per host with two retries. Image times: EUMETSAT GetCapabilities, GIBS DescribeDomains, JMA targetTimes_fd.json, every 2 minutes. Flat map: renderWorldCopies false, max bounds ±180°, min zoom so one world fills the width. Observed clouds, dust and lightning come from EUMETSAT Meteosat-12 (MTG) WMS layers: the newest frame time is read from each layer's GetCapabilities every 2 minutes and requested with an explicit TIME, so the map shows the real image time and refreshes by itself. The clouds layer at "Now" is computed in the browser from the GeoColour and IR 10.5 frames; later steps and CAPE/pressure centres use cached Open-Meteo grids (1.5°, 464 points, lon 15–57°E, lat 19.5–42°N, 60-minute cache, reloaded while the map is open). src/services/mapModelPlan.ts decides, per field, step and model button, what is drawn: the selected model's grid; for blend/ICON, DWD tiles where DWD is better (temperature, rain, wind); otherwise a fallback (ECMWF grid, then DWD) with a one-line notice in the source card. src/services/pressureCentres.ts finds L/H centres (refined between grid points), builds smooth isobars every 4 hPa (bicubic upsampling + contouring) and links centres hour by hour into tracks; during play the pressure field animates hourly. Grid steps use the nearest whole hour.
- Serverless functions: credential protection and origin validation.

## الأداء | Performance

- تُحمّل مكتبة الخريطة عند طلبها فقط، وهي في ملف بناء مستقل.
- رقم ذاكرة عامل الخدمة v5، فيُحذف التخزين القديم عند التحديث.
- تُخفف المؤثرات المكلفة على أجهزة اللمس.
- تُخزن ملفات البناء الثابتة بذاكرة تخزين طويلة.
- تعرض الخريطة قيمة واحدة عند الموقع المختار لتقليل الازدحام والطلبات.

- The map bundle loads only when requested and is built as a separate chunk.
- The service worker cache is version v5, so old caches are cleared on update.
- Expensive visual effects are reduced on touch devices.
- Hashed production assets use long-lived caching.
- The map renders a single selected-location value to reduce clutter and requests.

## فحص الإنتاج | Production checks

```bash
npm run build
```

افحص أن المصدرين الثانويين يظهران «متاح» بعد ضبط متغيرات الاستضافة، وأن البحث والخريطة يعملان على الهاتف والكمبيوتر.

Verify that both protected secondary providers show as available after hosting variables are configured, and test search and map behavior on both mobile and desktop.
