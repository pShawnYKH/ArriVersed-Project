# ArriVersed

Web-based public transport terminal dispatch, AI webcam seat occupancy counter, and live route ETA & weather monitoring portal for Calamba <-> Batangas City routes.

## Locked Feature Scope
- **Public Commuter Portal (`index.html`, No Login):**
  - Live terminal bay board via Firebase Realtime Database (`onValue`)
  - Direction filter (Calamba -> Batangas City / Batangas City -> Calamba)
  - Live highway ETA, traffic delay (TomTom Routing API), and destination weather (Open-Meteo API)
  - Estimated arrival countdown for departed trips
- **Admin / Operator Console (`dispatcher.html`, Firebase Auth Required):**
  - Email/Password login for operators only
  - Browser AI webcam seat counter using TensorFlow.js (`coco-ssd`) with bounding boxes, confidence slider, and 2-second debounce
  - Bay assignment, editable max capacity, manual `+1` / `-1` overrides, and trip status controls (`QUEUED`, `BOARDING`, `FULL`, `DEPARTED`)
  - Telemetry sync to Firebase (caches TomTom + Open-Meteo data)
  - Fleet & route CRUD plus trip history logs with CSV export

## Tech Stack
* **Frontend:** HTML5, CSS3, JavaScript, TensorFlow.js (`@tensorflow-models/coco-ssd`)
* **Backend & Database:** Relational Database (MySQL / PostgreSQL) + Server-Side REST Endpoints
* **External APIs:** TomTom Routing API, Open-Meteo Weather API
