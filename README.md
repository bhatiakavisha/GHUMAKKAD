GHUMAKKAD - Explore | Experience | Empower 🌍🏕️

About the Project 📌
घुमक्कड़ is more than just a travel platform—it’s a movement! We aim to create meaningful travel experiences where adventurers give back to the communities they visit.


🌱 Key Features-

Book a Trip 📅 – Plan seamless trekking & camping adventures.

Impactful Travel 💡 – Teach, donate, and support local people.

Interactive Map 🗺️ – Explore hidden gems across India.

Custom Itinerary Planner 📍 – Personalize your journey.

Secure Payment Gateway 💳 – Book hassle-free trips.

Gemini AI Chat 🤖 – Get instant travel assistance & tips.

NGO & Local Community Integration ❤️ – Connect with organizations that make a difference.



Tech Stack 🛠️-

Frontend: HTML, CSS, JavaScript

Database: Formspree (latest, less complex web3 form)

APIs: Gemini AI API, Formspree

Styling: Vanilla CSS, Bootstrap


Future Enhancements 🚀-

🔜 Partnering with more NGOs & Schools for greater impact.

🔜 Adding a "Skill Swap" feature where travelers can share expertise.

🔜 Expanding to remote villages across India.

🔜 Enabling a donation system for those who can’t travel but want to contribute.

Live Demo- https://bhatiakavisha.github.io/GHUMAKKAD/  

## Gemini chatbot backend

The Gemini API key stays in the backend and is loaded from `backend/.env`.
Use Node.js 18 or later.

1. Copy `backend/.env.example` to `backend/.env` and set `GEMINI_API_KEY` to
   your own key. Do not commit the `.env` file.
2. From the project root, run:

   ```powershell
   cd backend
   npm install
   npm start
   ```

3. For local browser testing, serve the project root at
   `http://localhost:5500` or `http://127.0.0.1:5500` (for example, with VS
   Code Live Server). The chatbot sends messages to
   `http://localhost:5000/api/chat`.

The non-billing health check is `GET http://localhost:5000/api/health`. Its
`geminiApiKeyConfigured` field indicates only whether a non-empty key is set;
it does not validate the key or call Gemini.

The backend uses Gemini `gemini-2.5-flash`. GitHub Pages serves static files
only, so production chat requires deploying this Node backend separately.
Before the chatbot script runs, set
`window.GHUMAKKAD_API_URL = "https://<your-backend-host>/api/chat"` to the
deployed endpoint. The backend CORS allowlist must also include the frontend
origin. Never put the Gemini key in frontend code or frontend configuration.
