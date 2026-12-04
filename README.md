# ArriVersed

Real-time public transport terminal dispatch, AI webcam passenger counting, live corridor tracking, and highway ETA/weather monitoring portal for the **Calamba Crossing <-> Batangas City Grand Terminal** corridor.

## Key Features

### Public Commuter Board (`index.html`, No Login Required)
- **Live Terminal Bay Board:** Real-time bay occupancy synced via Firebase Realtime Database (`onValue`), displaying open seats, color-coded load bars, assigned unit and plate tag, next standby bus in queue, waiting-in-queue commuter count, and route filters.
- **Switchable Route Map & Bus Seat Visual:**
  - **Live Route Map:** Interactive Leaflet.js map with manually traced southbound (Calamba to Batangas City) and northbound (Batangas City to Calamba) SLEX/STAR Tollway corridors, Street/Dark map toggle, terminal pins, and live interpolated bus markers with trip popups.
  - **Bus Seat Overview:** Top-down horizontal cabin layout dynamically scaled to each bus's seat capacity for a quick visual estimate of seat fullness, accessible via the switcher or the **Seats** button on any bay card.
- **Road & Weather Strip:** Live highway travel time, traffic delay minutes (TomTom Routing API in `bus` mode), and destination temperature/conditions (Open-Meteo API).
- **On the Road Tracking:** Live en-route bus cards with progress bars, distance estimates, arrival countdowns, and one-click **Show on map** focus.
- **Smart Commuter Notifications:** Service worker (`sw.js`) and in-app toast alerts with audio chime and vibration. Commuters can follow specific bays or active trips (saved in `localStorage`) for boarding, low-seat (5 or fewer left), departure, arrival, and terminal advisory alerts.

### Dispatcher Operations Desk (`dispatcher.html`, Firebase Auth Required)
- **Responsive Operations Shell:** Protected behind Firebase Email/Password authentication, featuring a floating desktop left icon rail that adapts into a mobile bottom navigation bar, compact top KPI pills (`Trips`, `Moved`, `Avg Load`, `Open Bays`), a **Show all** toggle, and live status dots for background camera and active advisories.
- **Bay Controls & Automated Fleet Rotation:**
  - Filterable bay grid (`All`, `Boarding`, `Standby`, `Full`, `Closed`) with `-1`, `+1`, exact seat input, clear, waiting-in-queue controls, `+ Add Bay`, and `Delete Bay`.
  - Automatic `BOARDING` / `FULL` status clamping, closed-bay write protection, and `MANUAL LOCK` / `Resume AI` safeguards.
  - Dispatching a bus automatically logs the trip, moves the unit to `en_route`, pulls the next FIFO standby bus into the bay, and rotates arriving buses into the destination terminal queue (auto-checked every 10 seconds or via **Confirm Arrival**).
- **Stacked En-Route Progress Lanes:** Full-width animated highway progress bars with moving directional bus icons, live percentage, and progress-weighted ETA recalculation when mid-trip traffic updates.
- **Dual-Mode AI Webcam Passenger Counter (`js/ai-vision.js`):**
  - Runs client-side with TensorFlow.js and COCO-SSD (`lite_mobilenet_v2`), featuring person-only filtering, IoU deduplication, velocity-predicted tracking, box smoothing, occlusion coasting, track relinking, and background-safe execution across tabs.
  - **People in View Mode:** Syncs confirmed headcount after a 2-second stability hold.
  - **Entry / Exit Walk-Through Mode:** Direction-of-travel counting (`+1 IN` / `-1 OUT`) with configurable `IN` direction, movement threshold slider (`10%` to `60%`), orange motion trails, detection quality selector (`320px` / `480px` / `640px`), manual test buttons, and a live event log.
- **Fleet & Routes Management (CRUD):** Add, edit, and remove buses and routes with automatic cleanup of bay references upon deletion.
- **Dispatch Log, Analytics & CSV Export:**
  - Period filter (`Today`, `Yesterday`, `Last 7 Days`, `This Month`, `All Time`).
  - Interactive SVG multi-mode bar and smooth trend chart (`Passengers`, `Route Mix`, `Peak Hours`) with hover/touch tooltips.
  - Interactive SVG share donut chart (`Route`, `Bay`, `Bus`) with seat utilization bar, average ETA, and high-load trip count.
  - Manual trip log add/edit/delete controls and one-click CSV download.
- **Passenger Service Advisories:** Publish or clear live `info`, `warning`, or `urgent` notices directly to all commuter screens.

## Tech Stack
- **Frontend:** HTML5, CSS3 (Glassmorphic Dark UI, Responsive Grid/Flex), Modular ES6+ JavaScript
- **Cloud Backend & Auth:** Firebase Realtime Database, Firebase Authentication (`v10.12.2`)
- **AI / Computer Vision:** TensorFlow.js (`v4.20.0`), COCO-SSD (`v2.2.3`, `lite_mobilenet_v2`)
- **Mapping & External APIs:** Leaflet.js (`v1.9.4`) + OpenStreetMap, TomTom Routing API, Open-Meteo Weather API
- **Browser APIs:** Service Workers, Notifications API, Web Audio API, LocalStorage, MediaDevices (Webcam), Canvas 2D, Inline SVG

## Project Structure
```text
ArriVersed/
├── index.html              # Public commuter board
├── dispatcher.html         # Authenticated dispatcher operations desk
├── manifest.json           # Web app manifest
├── sw.js                   # Service worker for commuter notifications
├── css/
│   └── styles.css          # Theme, map, seat view, ops rail, and analytics styles
└── js/
    ├── config.example.js   # Template for Firebase & TomTom keys
    ├── config.js           # Local API keys (gitignored, do not commit)
    ├── firebase-init.js    # Firebase initialization & shared helpers
    ├── commuter.js         # Public board, Leaflet map, seat visual, alerts
    ├── dispatcher.js       # Admin controls, fleet rotation, SVG analytics
    ├── ai-vision.js        # TensorFlow.js / COCO-SSD tracker & counter
    ├── telemetry.js        # Traced corridors, TomTom ETA & Open-Meteo sync
    ├── notify.js           # Service worker, audio chime, and toast alerts
    └── icons.js            # Inline SVG icons & weather icon resolver