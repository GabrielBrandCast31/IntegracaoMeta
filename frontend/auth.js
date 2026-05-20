"use strict";

// Login e cadastro sao servidos pelo mesmo FastAPI -> URL relativa.
const API_BASE = "http://localhost:8000";

const $ = (id) => document.getElementById(id);

function getToken() {
  return localStorage.getItem("auth_token") || "";
}
function saveToken(t) {
  localStorage.setItem("auth_token", t);
}

function showMsg(text, type) {  
  const el = $("msg");
  if (!el) return;
  el.textContent = text || "";
  el.className = "auth-msg" + (type ? " " + type : "");
}

async function postJSON(path, body) {
  const resp = await fetch(API_BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = {};
  try {
    data = await resp.json();
  } catch {
    /* resposta sem corpo JSON */
  }
  if (!resp.ok) throw new Error(data.detail || "Erro inesperado. Tente novamente.");
  return data;
}

// ------------------------------- LOGIN -----------------------------------
const loginForm = $("login-form");
if (loginForm) {
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("login-btn");
    btn.disabled = true;
    showMsg("Entrando...");
    try {
      const data = await postJSON("/api/auth/login", {
        email: $("login-email").value.trim(),
        password: $("login-password").value,
      });
      saveToken(data.token);
      window.location.replace("index.html");
    } catch (err) {
      showMsg(err.message, "error");
      btn.disabled = false;
    }
  });
}

// ------------------------------ CADASTRO ----------------------------------
// Etapa 1: senha de administrador. Etapa 2: dados do funcionario.
const gateForm = $("gate-form");
const registerForm = $("register-form");
if (gateForm && registerForm) {
  let adminPassword = "";

  gateForm.addEventListener("submit", (e) => {
    e.preventDefault();
    adminPassword = $("admin-pass").value;
    if (!adminPassword) {
      showMsg("Digite a senha de administrador.", "error");
      return;
    }
    gateForm.classList.add("hidden");
    registerForm.classList.remove("hidden");
    showMsg("");
    $("reg-name").focus();
  });

  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("register-btn");
    btn.disabled = true;
    showMsg("Cadastrando funcionário...");
    try {
      const data = await postJSON("/api/auth/register", {
        name: $("reg-name").value.trim(),
        email: $("reg-email").value.trim(),
        password: $("reg-password").value,
        admin_password: adminPassword,
      });
      showMsg(
        `Funcionário ${data.user.name} cadastrado. Ele já pode entrar pela página de login.`,
        "success",
      );
      registerForm.reset();
    } catch (err) {
      showMsg(err.message, "error");
      // Senha de administrador errada -> volta para a etapa 1.
      if (/administrador/i.test(err.message)) {
        registerForm.classList.add("hidden");
        gateForm.classList.remove("hidden");
        $("admin-pass").value = "";
        $("admin-pass").focus();
      }
    } finally {
      btn.disabled = false;
    }
  });
}
