// Configuración de BLACK LIST.
// Mientras "firebase" sea null, la app funciona en MODO DEMO: los datos se guardan
// solo en este móvil/navegador y no se comparten con el grupo.
// Para el modo compartido, pega aquí la configuración web de tu proyecto Firebase
// (Consola Firebase → Configuración del proyecto → Tus apps → App web → firebaseConfig).
window.LB_CONFIG = {
  firebase: null,
  // Ejemplo:
  // firebase: {
  //   apiKey: "AIza...",
  //   authDomain: "lista-beltza.firebaseapp.com",
  //   projectId: "lista-beltza",
  //   storageBucket: "lista-beltza.appspot.com",
  //   messagingSenderId: "1234567890",
  //   appId: "1:1234567890:web:abc123"
  // },

  // Clave pública VAPID para las notificaciones (npx web-push generate-vapid-keys).
  // La privada NUNCA va aquí: va en los secrets de GitHub.
  vapidPublicKey: null
};
