# ArriVersed

A web-based public transport terminal dispatch, AI webcam seat occupancy counter, and route ETA monitoring system built for inter-town commuter hubs (Calamba, Sto. Tomas, Lipa, and Batangas City).

## Overview
**ArriVersed** replaces manual clipboard headcounts at busy bus and modern jeepney terminals with browser-based computer vision and real-time commuter updates. Using a standard front-facing webcam feed and **TensorFlow.js (COCO-SSD)**, the system automatically detects seated passengers, updates available seat counts in a relational database, and broadcasts live bay assignments, highway ETAs, and destination weather advisories to waiting commuters.

## Key Features
* **AI Webcam Seat Occupancy Counter:** Uses the HTML5 MediaDevices API and TensorFlow.js (`coco-ssd`) to detect seated passengers from a live webcam feed (or high-resolution cabin simulation printouts) and calculate remaining seats automatically.
* **Dispatcher Management Console:** Role-based dashboard for assigning vehicles to loading bays, monitoring live AI bounding-box detections, toggling trip statuses (`Queued`, `Boarding`, `Full`, `Departed`), and applying manual `+1` / `-1` seat count overrides.
* **Live Public Commuter Board:** Auto-updating web portal displaying active loading bays, real-time seat occupancy progress bars, and recent departure logs across desktop and mobile browsers.
* **Route ETA & Destination Weather:** Integrates the **TomTom Routing API** for live highway travel durations and traffic congestion delays alongside the **Open-Meteo API** for destination weather conditions.

## Tech Stack
* **Frontend:** HTML5, CSS3, JavaScript, TensorFlow.js (`@tensorflow-models/coco-ssd`)
* **Backend & Database:** Relational Database (MySQL / PostgreSQL) + Server-Side REST Endpoints
* **External APIs:** TomTom Routing API, Open-Meteo Weather API
