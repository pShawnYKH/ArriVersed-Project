import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, DB_ROOT } from "./firebase-init.js";

const statusEl = document.getElementById("status");
const outputEl = document.getElementById("bays-output");

statusEl.textContent = "Step 1: commuter.js is running...";

const path = DB_ROOT ? `${DB_ROOT}/bays` : "bays";
outputEl.textContent = `Listening to: /${path}`;

const baysRef = ref(db, path);

onValue(
  baysRef,
  (snapshot) => {
    statusEl.textContent = "LIVE";
    const data = snapshot.val();
    outputEl.textContent = data ? JSON.stringify(data, null, 2) : "No bay data found.";
  },
  (error) => {
    statusEl.textContent = "Connection error";
    outputEl.textContent = error.message;
  }
);