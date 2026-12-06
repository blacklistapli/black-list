// Configuración de BLACK LIST.
// Mientras "firebase" sea null, la app funciona en MODO DEMO: los datos se guardan
// solo en este móvil/navegador y no se comparten con el grupo.
// Para el modo compartido, pega aquí la configuración web de tu proyecto Firebase
// (Consola Firebase → Configuración del proyecto → Tus apps → App web → firebaseConfig).
window.LB_CONFIG = {
  firebase: {
    apiKey: "AIzaSyBttNPQIcJX1toW1N16m5vTklPGaiZdUuY",
    authDomain: "black-list-37e9a.firebaseapp.com",
    projectId: "black-list-37e9a",
    storageBucket: "black-list-37e9a.firebasestorage.app",
    messagingSenderId: "1054852564539",
    appId: "1:1054852564539:web:cc3fd380620db65530be1e"
  },

  // Clave pública VAPID para las notificaciones (npx web-push generate-vapid-keys).
  // La privada NUNCA va aquí: va en los secrets de GitHub.
  vapidPublicKey: "BIj6ezyKe2Qn0Oc4B3iGqkpMzFy-7q5pyE2b2uUWEJcsanZaGEdWrYu1JLKY_TKp0YcfDJuzAmV9u02l6VZgQI4"
};
