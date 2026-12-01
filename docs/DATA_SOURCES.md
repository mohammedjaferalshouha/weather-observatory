# مصادر البيانات والرصد | Data Sources and Attribution

## مصادر التوقع | Forecast providers

### Open-Meteo

المصدر الرئيسي للتوقعات والبحث الجغرافي وبيانات النماذج العالمية وجودة الهواء.

Primary forecast, geocoding, global model, and air-quality data source.

- https://open-meteo.com/
- https://open-meteo.com/en/docs

### Visual Crossing

مصدر ثانوي مستقل للمقارنة. يُستدعى من دالة خادمية ولا يظهر مفتاحه في المتصفح.

Independent secondary comparison provider. It is called through a serverless function, so its key is never exposed to the browser.

- https://www.visualcrossing.com/weather-api/

### WeatherAPI

مصدر ثانوي إضافي للحالة الحالية والتوقع القصير، ومحمي بدالة خادمية.

Additional current-condition and short-range provider protected behind a serverless function.

- https://www.weatherapi.com/

## الخرائط والرصد | Maps and observations

### OpenFreeMap and OpenStreetMap

خريطة الأساس والبيانات الجغرافية المفتوحة.

Open base map and geographic data.

- https://openfreemap.org/
- https://www.openstreetmap.org/

### MapLibre

محرك عرض الخريطة المسطحة والكرة الأرضية.

Rendering engine for the flat map and globe.

- https://maplibre.org/

### RainViewer

إطارات رادار الهطول السابقة (للاستخدام الشخصي والتعليمي، حتى تكبير 7؛ التغطية فوق الأردن الداخلي محدودة).

Historical precipitation radar frames.

- https://www.rainviewer.com/api.html

### DWD Open Data (Deutscher Wetterdienst)

حقول الحرارة والهطول والرياح والرطوبة والضغط ومؤشر الأشعة اليومي من نموذجي ICON و AICON عبر خدمة WMS. كل طلب مثبت على آخر دورة رئيسية مكتملة (00/06/12/18 UTC وعمرها 8 ساعات على الأقل) حتى لا تظهر بلاطات فارغة.

Temperature, precipitation, wind, humidity, pressure and daily UV fields from ICON/AICON via WMS. Every request is pinned to the latest complete main run (00/06/12/18 UTC, at least 8 h old).

- https://maps.dwd.de/geoserver/dwd/ows

### EUMETSAT (EUMETView)

صور القمر الصناعي Meteosat-12 (MTG، طبقة mtg_fd:rgb_geocolour) كل 10 دقائق، وMeteosat-9 فوق المحيط الهندي (msg_iodc:rgb_naturalenhncd نهارًا وmsg_iodc:ir108 ليلًا) كل 15 دقيقة، والغيوم المرصودة عند «الآن» (GeoColour مع الأشعة تحت الحمراء ir105_hrfi)، ورصد الغبار (mtg_fd:rgb_dust)، والبروق المرصودة من مستشعر البروق على MTG كل 5 دقائق. بيانات Core بترخيص CC BY 4.0.

Meteosat-12 (MTG) GeoColour imagery every 10 min (mtg_fd:rgb_geocolour), Meteosat-9 IODC (msg_iodc:rgb_naturalenhncd by day, msg_iodc:ir108 at night) every 15 min, observed clouds at "Now" (GeoColour + IR 10.5 ir105_hrfi), Dust RGB (mtg_fd:rgb_dust), and observed lightning from the MTG Lightning Imager every 5 min. Core data under CC BY 4.0 — "Contains modified EUMETSAT Meteosat data 2026".

- https://view.eumetsat.int/geoserver/ows

### ECMWF open data (توقع الغيوم للعالم كله)

توقع الغطاء السحابي الكلي (tcc) من نموذج ECMWF IFS بدقة 0.25° للعالم كله، كل 3 ساعات لغاية +96. مهمة GitHub Actions (`.github/workflows/ecmwf-clouds.yml` و`scripts/ecmwf_clouds.py`) تشتغل كل 3 ساعات: إذا نزل تشغيل جديد كامل تنزّل رسالة tcc فقط من كل ملف (طلبات Range من ملفات ‎.index)، وترسم صور PNG شفافة بألوان طبقة الغيوم، وتنشرها مع `manifest.json` على فرع `cloud-data` (بدون تاريخ). الموقع يقرأها من raw.githubusercontent.com. لا حساب ولا مفتاح، ولا حصة على الزوار. لو توقفت المهمة تضل آخر صور ظاهرة مع وقت تشغيلها. لنماذج GFS/ICON/GEM/JMA: داخل الشرق الأوسط من شبكة النموذج، وباقي العالم من ECMWF. «الآن» = غيوم مرصودة من تجميعة الأقمار الخمسة.

Whole-world total cloud cover (tcc) from ECMWF IFS 0.25°, 3-hourly to +96 h. A GitHub Actions job renders transparent PNGs + `manifest.json` every 3 h when a new complete run is out, force-pushed to the `cloud-data` branch and read from raw.githubusercontent.com. No account, no key, no per-visitor quota. Licence CC-BY 4.0 (© ECMWF). Other models: their grid inside the Middle East, ECMWF elsewhere. "Now" = observed clouds from the five-satellite composite.

- https://data.ecmwf.int/forecasts

### Open-Meteo (خرائط ومؤشرات)

شبكة إقليمية للغطاء السحابي الكلي، واحتمال العواصف الرعدية (CAPE)، وضغط سطح البحر لتحديد المنخفضات والمرتفعات (L/H)، وقراءات المواقع على الخريطة، ومؤشر الأشعة والغبار من واجهة جودة الهواء.

Regional grids per model (ECMWF IFS, GFS, ICON, GEM, JMA GSM; 1.5°, 464 points, lon 15–57°E, lat 19.5–42°N, cached 60 min, loaded only when that model's button is used) for the model-driven map fields (2 m temperature, 6-hour rain, cloud cover, 10 m wind, 2 m humidity, sea-level pressure, CAPE), the L/H centres, tracks and isobars, map point readings, plus UV and dust from the air-quality API. Each grid load counts as about 464 of Open-Meteo's 10,000 free daily calls per IP. Known gaps (checked 1 Dec 2026): JMA has no CAPE, GEM has a few missing hours; the map then falls back to ECMWF and says so.

شبكة لكل نموذج (ECMWF وGFS وICON وGEM وJMA) تُحمّل فقط عند الضغط على زر النموذج، وتغذي حقول الخريطة ومراكز الضغط ومساراتها وخطوط تساوي الضغط. كل تحميل يعادل نحو 464 من 10,000 طلب مجاني يوميًا لكل عنوان IP.

- https://open-meteo.com/

### GDACS

الأعاصير المدارية النشطة ومعلومات الإنذار.

Active tropical cyclones and global alert information.

- https://www.gdacs.org/

## ملاحظة | Notice

تظل حقوق البيانات والعلامات لكل مزود وفق شروطه الخاصة. قيم المقارنة والتجميع في التطبيق مشتقة من البيانات المتاحة وقت الطلب، وليست بديلًا عن التحذيرات الرسمية.

All data and trademarks remain subject to their respective provider terms. Comparison and blend values are derived from data available at request time and are not a substitute for official warnings.


## أقمار العالم الأخرى / Other geostationary satellites (hotfix 1 Dec 2026)

- Himawari-9 (140.7°E), وكالة الأرصاد اليابانية JMA: بلاطات `https://www.jma.go.jp/bosai/himawari/data/satimg/{time}/fd/{time}/REP/ETC|B13/TBB/{z 3–5}/{x}/{y}.jpg`، الوقت من `targetTimes_fd.json`، كل 10 دقائق. Free JMA public tiles, CORS open.
- GOES-East (75.2°W) وGOES-West (137.2°W)، NOAA عبر NASA GIBS: `GOES-East_ABI_GeoColor` / `GOES-West_ABI_GeoColor` WMTS GoogleMapsCompatible_Level7 مع TIME صريح من DescribeDomains، كل 10 دقائق. Free, no key, CORS open.
- القطبان (فوق ~76°) خارج رؤية الأقمار الثابتة فيظهر تحتها خريطة الأساس. Poles beyond ~76° are outside geostationary view.
