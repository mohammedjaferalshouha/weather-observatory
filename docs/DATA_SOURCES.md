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

### Open-Meteo (خرائط ومؤشرات)

شبكة إقليمية للغطاء السحابي الكلي، واحتمال العواصف الرعدية (CAPE)، وضغط سطح البحر لتحديد المنخفضات والمرتفعات (L/H)، وقراءات المواقع على الخريطة، ومؤشر الأشعة والغبار من واجهة جودة الهواء.

Regional grid (ECMWF IFS, 1.5°, 368 points, cached 60 min) for the cloud-cover forecast (+6 h onwards), thunderstorm potential (CAPE) and sea-level pressure centres (L/H), map point readings, plus UV and dust from the air-quality API.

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
