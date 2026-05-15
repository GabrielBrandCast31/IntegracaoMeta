"""Autenticacao do Dashboard: cadastro de funcionarios, login e JWT.

Os usuarios ficam num SQLite local (backend/users.db). A pagina de cadastro
e protegida por uma senha de administrador (ADMIN_PASSWORD no .env) que so o
dono do app conhece -- sem ela ninguem consegue criar novos acessos.
"""

import os
import sqlite3
import time
from pathlib import Path

import bcrypt
import jwt

DB_PATH = Path(__file__).resolve().parent / "users.db"

JWT_ALGORITHM = "HS256"
TOKEN_TTL_SECONDS = 60 * 60 * 12  # token expira em 12 horas


def _jwt_secret() -> str:
    return os.getenv("JWT_SECRET", "")


def _admin_password() -> str:
    return os.getenv("ADMIN_PASSWORD", "")


class AuthError(Exception):
    """Erro de autenticacao com mensagem segura para mostrar ao usuario."""


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """Cria a tabela de usuarios se ainda nao existir."""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                name          TEXT    NOT NULL,
                email         TEXT    NOT NULL UNIQUE,
                password_hash TEXT    NOT NULL,
                created_at    INTEGER NOT NULL
            )
            """
        )


def _hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _check_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def register_user(name: str, email: str, password: str, admin_password: str) -> dict:
    """Cadastra um funcionario. Exige a senha de administrador correta."""
    if not _admin_password():
        raise AuthError("Cadastro indisponivel: defina ADMIN_PASSWORD no .env do servidor.")
    if admin_password != _admin_password():
        raise AuthError("Senha de administrador incorreta.")

    name = (name or "").strip()
    email = (email or "").strip().lower()
    if not name or not email or not password:
        raise AuthError("Preencha nome, e-mail e senha.")
    if "@" not in email or "." not in email:
        raise AuthError("Informe um e-mail valido.")
    if len(password) < 6:
        raise AuthError("A senha deve ter ao menos 6 caracteres.")

    with _connect() as conn:
        exists = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if exists:
            raise AuthError("Ja existe um funcionario com esse e-mail.")
        conn.execute(
            "INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
            (name, email, _hash_password(password), int(time.time())),
        )
    return {"name": name, "email": email}


def login(email: str, password: str) -> str:
    """Valida e-mail/senha e devolve um JWT assinado."""
    if not _jwt_secret():
        raise AuthError("Login indisponivel: defina JWT_SECRET no .env do servidor.")

    email = (email or "").strip().lower()
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if not row or not _check_password(password or "", row["password_hash"]):
        raise AuthError("E-mail ou senha incorretos.")

    now = int(time.time())
    payload = {
        "sub": str(row["id"]),
        "name": row["name"],
        "email": row["email"],
        "iat": now,
        "exp": now + TOKEN_TTL_SECONDS,
    }
    return jwt.encode(payload, _jwt_secret(), algorithm=JWT_ALGORITHM)


def verify_token(token: str) -> dict | None:
    """Decodifica o JWT. Devolve o payload, ou None se for invalido/expirado."""
    secret = _jwt_secret()
    if not secret or not token:
        return None
    try:
        return jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None