import fs from "fs";

const content = `export const firebaseConfig = {
  apiKey: "${process.env.FIREBASE_API_KEY || ""}",
  authDomain: "arriversed-route-planner.firebaseapp.com",
  databaseURL: "https://arriversed-route-planner-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "arriversed-route-planner",
  storageBucket: "arriversed-route-planner.firebasestorage.app",
  messagingSenderId: "${process.env.FIREBASE_MESSAGING_SENDER_ID || ""}",
  appId: "${process.env.FIREBASE_APP_ID || ""}"
};
export const DB_ROOT = "";
export const TOMTOM_API_KEY = "${process.env.TOMTOM_API_KEY || ""}";
`;

fs.mkdirSync("js", { recursive: true });
fs.writeFileSync("js/config.js", content);
console.log("Generated js/config.js");