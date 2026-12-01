<div align="center">

# Global Weather Observatory

### Your weather now, with more precise forecasts from multiple global models

A bilingual, mobile-first weather experience that combines forecasts, model comparison, and interactive global maps.

[Live application](https://global-weather-observatory.netlify.app) · [Arabic documentation](../README.md) · [Demo video](video/weather-observatory-demo.mp4)

</div>

![Weather Observatory preview](video/weather-observatory-preview.gif)

## Overview

Weather Observatory is a progressive web application for desktop and mobile. It combines an open primary weather source with two server-protected secondary providers and exposes five global forecast models in a single responsive interface.

![Arabic overview](images/overview-ar.png)

## Highlights

- Full Arabic right-to-left interface and optional English interface.
- Arabic and English city search with diacritic and hamza normalization.
- Search by city name or geographic coordinates.
- Localized city and country names when switching languages.
- Country flags in search, favorites, and current-location results.
- Multiple favorites and a locally stored search history.
- Live backgrounds driven by weather conditions and time of day.
- Hourly forecast with detailed weather metrics.
- Daily forecast up to sixteen days, subject to each model's real horizon.
- One forecast-source selection shared by hourly, daily, and map views.
- Custom comparison of any two or more models.
- Shared-period and full-available-period comparison modes.
- Custom model blending with participating-model flags.
- Interactive model temperature chart.
- Flat world map and optional 3D globe.
- Temperature, precipitation (6-hour totals), clouds (observed by satellite at "Now", model forecast afterwards), wind, humidity, pressure, ultraviolet, and dust fields for every step from now to +72 hours.
- Low and high pressure centres (L and H) on the pressure field at every forecast step.
- Lightning and thunderstorms layer: flashes actually observed by satellite now, refreshed every 5 minutes, and thunderstorm potential for forecast steps.
- Recent rain radar with frame playback, global satellite imagery (Meteosat-12, Meteosat-9, Himawari-9, GOES-East and GOES-West blended without black disc edges) every 10–15 minutes with each image time, real dust observation, and active tropical cyclones.
- The real valid time of the selected step shown on the map.
- A single selected-location weather value with an approximate model-resolution area.
- Live geolocation and point selection directly from the map.
- Temperature, wind, time, and reduced-motion preferences.
- Shareable weather summary card.
- Installable progressive web application.
- Graceful fallback when a secondary provider is unavailable.

## Forecast models

![Model comparison](images/model-comparison.png)

| Model | Region | Maximum displayed horizon |
|---|---|---:|
| European | Europe | 15 days |
| American | United States | 16 days |
| German | Germany | 7.5 days |
| Canadian | Canada | 10 days |
| Japanese | Japan | 11 days |

When a model reaches the end of its real data horizon, the application uses only models that still provide data for that day and displays the flags of actual participants. It does not fabricate forecasts beyond an available model range.

## Interactive weather map

![Interactive weather map](images/weather-map.png)

The map is loaded on demand to protect mobile performance. Users can select the weather field, forecast source, and time, then choose one location for a clear value instead of rendering crowded labels across the viewport.

- Forecast fields come from the latest complete model run, so the image really changes between Now, +6, +12, +24, +48, and +72.
- Precipitation is a 6-hour total; the map card states the exact window in local time (e.g. Thursday 04:00 to 10:00).
- Clouds: at "Now" real clouds observed by Meteosat-12, refreshed every 10 minutes; from +6 on, the ECMWF cloud-cover forecast with its model run time.
- The model buttons (ECMWF, GFS, ICON, GEM, JMA) change the map fields themselves, not only the location forecast: temperature, precipitation, cloud forecast, wind, humidity, pressure and thunderstorm potential. When the chosen model lacks a field or time step, the map draws the best alternative and says so in one line in the source card (e.g. "JMA doesn't provide thunderstorm potential… showing the European ECMWF model instead"). The source card always names the source actually drawn.
- Pressure shows isobars every 4 hPa with labels, low and high centres (L and H) with their values, and each centre's track over the forecast with day, time and pressure at each point plus a direction arrow, noting whether a low deepens or fills. On play, isobars and centres move smoothly hour by hour.
- "Now" for model fields is the nearest available hour, and its exact time is shown.
- Lightning and thunderstorms: at Now, flashes observed by satellite (refreshed every 5 minutes); from +6 onward, thunderstorm potential from atmospheric instability (CAPE).
- Satellite is a live blend of five geostationary satellites covering the whole world except the poles (beyond geostationary view); dust is Meteosat-12. Both refresh by themselves and are not forecasts; the map names every satellite shown with its image time. The flat map shows the world once at any screen width.
- Radar shows the latest observed frames with a play button.
- A selected-point reading appears in about one second.

## Data sources

- Forecast map fields: German Weather Service (DWD) ICON and AICON, pinned to the latest complete run.
- Clouds, point readings, and thunderstorm potential: the open forecast provider (Open-Meteo).
- Radar: latest observed precipitation frames (RainViewer).
- Satellite: Meteosat-12 (MTG GeoColour) for Europe/Africa/Middle East and Meteosat-9 IODC over the Indian Ocean (EUMETSAT), Himawari-9 for Asia/Pacific (JMA), GOES-East and GOES-West for the Americas (NOAA via NASA GIBS); infrared is used at night where no daylight image exists.
- Observed clouds at "Now": Meteosat-12 every 10 minutes (EUMETSAT).
- Dust: Meteosat-12 Dust RGB every 10 minutes (EUMETSAT).
- Lightning: MTG Lightning Imager every 5 minutes (EUMETSAT).
- Tropical cyclones: Global Disaster Alert and Coordination System (GDACS).
- Two optional server-protected weather providers for independent comparison.

See [Data sources and attribution](DATA_SOURCES.md) for technical details and official links.

## Local development

```bash
npm install
npm run dev
```

Open:

```text
http://localhost:3000/
```

## Production build

```bash
npm run build
```

Production assets are generated in:

```text
dist
```

## Hosting variables

Never commit provider credentials. Configure these values in the hosting dashboard:

```text
WEATHERAPI_KEY
VISUALCROSSING_KEY
ALLOWED_ORIGINS
```

The serverless functions keep provider keys out of the browser and production bundle, refuse requests without an allowed Origin or Referer, and cache replies for 10 minutes.

## Privacy

- No application account is required.
- No advertising or analytics tracker is included.
- Favorites, search history, and preferences stay in the user's browser.
- Geolocation is requested only after the user explicitly selects the live-location action.

## License

The project source code is available under the [MIT License](../LICENSE). You may use, modify, and distribute it while retaining the copyright and license notice.

Weather data, maps, trademarks, and external services remain subject to their providers' terms and licenses as documented in the [data sources guide](DATA_SOURCES.md).

## Developer

Designed and developed by Mohammed Jafer Al-Shouha

© 2026
