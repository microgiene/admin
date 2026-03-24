// ✅ Firebase 프로젝트 설정값 (자동 적용 완료)
const firebaseConfig = {
  apiKey: "AIzaSyC60tTy4tKvS51BPANHhAWTECwP0GTk0ik",
  authDomain: "microgiene-admin.firebaseapp.com",
  projectId: "microgiene-admin",
  storageBucket: "microgiene-admin.firebasestorage.app",
  messagingSenderId: "1004504207911",
  appId: "1:1004504207911:web:df8c6d1cb8a88546e3f402"
};

// 회사 초대코드 (직원들에게만 알려주세요!)
const INVITE_CODE = "microgiene2024";

// 구글 앱스 스크립트 URL (기존 웹훅 주소)
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz-kwTLp58qmjgfk3xhLtHDXyYqjCD9vQpfPBkd6cmiB42QgfAO_ykLAvIopgRwvJG3/exec';

firebase.initializeApp(firebaseConfig);
