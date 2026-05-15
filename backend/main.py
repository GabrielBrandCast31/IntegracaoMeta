"""API FastAPI do Dashboard Meta Ads.

Endpoints:
  POST /api/dashboard  -> busca campanhas + insights no Meta e devolve dados tratados
  POST /api/analyze    -> responde perguntas de analise (Claude API, com fallback local)
  GET  /api/health     -> status do servico

Tambem serve o frontend estatico (pasta ../frontend) na raiz.
"""

import asyncio
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import ai_analysis
import analysis
import auth
import meta_client

load_dotenv()
auth.init_db()

API_VERSION = os.getenv("META_API_VERSION", "v23.0")
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(title="Dashboard Meta Ads", version="1.0.0")

# Libera o frontend (servido em outra origem/porta) para chamar a API.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)



class DashboardRequest(BaseModel):
    access_token: str
    account_id: str
    date_preset: str = "last_30d"


class OverviewRequest(BaseModel):
    access_token: str
    date_preset: str = "last_30d"
    # Opcional: limita a busca a estas contas. Vazio = todas as contas do token.
    account_ids: list[str] = []


class AnalyzeRequest(BaseModel):
    question: str
    campaigns: list[dict]
    currency: str = "BRL"


class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str
    admin_password: str


class LoginRequest(BaseModel):
    email: str
    password: str


# Validacao de JWT nas rotas protegidas.
_bearer = HTTPBearer(auto_error=False)


def require_auth(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict:
    """Dependencia que exige um JWT valido. Devolve o payload do token."""
    payload = auth.verify_token(creds.credentials) if creds else None
    if not payload:
        raise HTTPException(
            status_code=401,
            detail="Sessão inválida ou expirada. Faça login novamente.",
        )
    return payload


def _to_int(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


async def _load_client(
    http: httpx.AsyncClient, acc: dict, token: str, date_preset: str, sem: asyncio.Semaphore
) -> dict:
    """Monta o objeto de um cliente (conta de anuncios) com campanhas e metricas.

    Um erro em uma conta (permissao, etc.) nao derruba as demais: fica em "error".
    O semaforo limita quantas contas sao consultadas ao mesmo tempo.
    """
    account_id = str(acc.get("account_id") or acc.get("id", "")).replace("act_", "")
    error = None
    campaigns: list[dict] = []
    try:
        async with sem:
            raw_campaigns, raw_insights = await asyncio.gather(
                meta_client.fetch_campaigns(http, API_VERSION, account_id, token),
                meta_client.fetch_campaign_insights(
                    http, API_VERSION, account_id, token, date_preset
                ),
            )
        campaigns = analysis.build_campaigns(raw_campaigns, raw_insights)
    except meta_client.MetaAPIError as e:
        error = str(e)
    except httpx.HTTPError:
        error = "Falha de conexão com a conta."

    return {
        "account_id": account_id,
        "name": acc.get("name") or account_id,
        "currency": acc.get("currency") or "BRL",
        "account_status": _to_int(acc.get("account_status")),
        "amount_spent": meta_client.cents(acc.get("amount_spent")),
        "spend_cap": meta_client.cents(acc.get("spend_cap")),
        "balance": meta_client.cents(acc.get("balance")),
        "campaigns": campaigns,
        "summary": analysis.build_summary(campaigns),
        "error": error,
    }


@app.get("/api/health")
async def health():
    return {"status": "ok", "ai_enabled": ai_analysis.is_available(), "meta_api": API_VERSION}


@app.post("/api/auth/register")
async def auth_register(req: RegisterRequest):
    """Cadastra um funcionario. Protegido pela senha de administrador."""
    try:
        user = auth.register_user(req.name, req.email, req.password, req.admin_password)
    except auth.AuthError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True, "user": user}


@app.post("/api/auth/login")
async def auth_login(req: LoginRequest):
    """Valida e-mail/senha e devolve o JWT de acesso."""
    try:
        token = auth.login(req.email, req.password)
    except auth.AuthError as e:
        raise HTTPException(status_code=401, detail=str(e))
    return {"token": token}


@app.get("/api/auth/me")
async def auth_me(user: dict = Depends(require_auth)):
    """Confirma se o JWT enviado ainda e valido (usado para proteger o app)."""
    return {"name": user.get("name"), "email": user.get("email")}


@app.post("/api/dashboard")
async def get_dashboard(req: DashboardRequest, user: dict = Depends(require_auth)):
    """Busca campanhas e metricas no Meta e devolve tudo pronto para o dashboard."""
    token = req.access_token.strip()
    account_id = req.account_id.strip().replace("act_", "")
    if not token or not account_id:
        raise HTTPException(status_code=400, detail="Informe o access token e o ID da conta.")

    try:
        async with httpx.AsyncClient(timeout=60) as client:
            account = await meta_client.fetch_account(client, API_VERSION, account_id, token)
            raw_campaigns = await meta_client.fetch_campaigns(
                client, API_VERSION, account_id, token
            )
            raw_insights = await meta_client.fetch_campaign_insights(
                client, API_VERSION, account_id, token, req.date_preset
            )
    except meta_client.MetaAPIError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Falha de conexão com a API do Meta.")

    campaigns = analysis.build_campaigns(raw_campaigns, raw_insights)

    return {
        "account": {
            "id": account_id,
            "name": account.get("name", ""),
            "currency": account.get("currency", "BRL"),
        },
        "campaigns": campaigns,
        "summary": analysis.build_summary(campaigns),
        "insights": analysis.auto_insights(campaigns),
    }


@app.post("/api/overview")
async def get_overview(req: OverviewRequest, user: dict = Depends(require_auth)):
    """Busca todas as contas (clientes) do token e devolve campanhas + metricas.

    Cada conta de anuncios e tratada como um cliente. Quando account_ids vem
    vazio, lista todas as contas que o token consegue acessar.
    """
    token = req.access_token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="Informe o access token.")

    try:
        async with httpx.AsyncClient(timeout=120) as client:
            ids = [a.strip().replace("act_", "") for a in req.account_ids if a.strip()]
            if ids:
                accounts = list(await asyncio.gather(
                    *[meta_client.fetch_account(client, API_VERSION, i, token) for i in ids]
                ))
            else:
                # Caminho principal: contas dos Business Managers do token
                # (contas proprias + de clientes da agencia). Sem Business,
                # cai no me/adaccounts.
                businesses = await meta_client.fetch_businesses(client, API_VERSION, token)
                if businesses:
                    groups = await asyncio.gather(*[
                        meta_client.fetch_business_accounts(
                            client, API_VERSION, b["id"], token
                        )
                        for b in businesses
                    ])
                    by_id: dict[str, dict] = {}
                    for group in groups:
                        for acc in group:
                            by_id[acc["account_id"]] = acc
                    accounts = list(by_id.values())
                else:
                    accounts = await meta_client.fetch_ad_accounts(client, API_VERSION, token)

            sem = asyncio.Semaphore(8)
            clients = await asyncio.gather(
                *[_load_client(client, acc, token, req.date_preset, sem) for acc in accounts]
            )
    except meta_client.MetaAPIError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Falha de conexão com a API do Meta.")

    if not clients:
        raise HTTPException(
            status_code=400,
            detail="Nenhuma conta de anúncios encontrada para este token.",
        )

    return {"date_preset": req.date_preset, "clients": list(clients)}


@app.post("/api/analyze")
async def analyze(req: AnalyzeRequest, user: dict = Depends(require_auth)):
    """Responde uma pergunta de analise sobre as campanhas filtradas.

    Usa a Claude API quando ANTHROPIC_API_KEY esta configurada; caso contrario
    (ou se a chamada falhar) cai no motor de analise local.
    """
    question = (req.question or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Digite uma pergunta.")

    if ai_analysis.is_available():
        try:
            answer = await ai_analysis.analyze_with_ai(question, req.campaigns, req.currency)
            return {"answer": answer, "source": "ai"}
        except ai_analysis.APIError as e:
            # Falha na API da Anthropic -> usa o fallback local sem derrubar a requisicao.
            answer = analysis.analyze_question(question, req.campaigns)
            return {"answer": answer, "source": "local", "warning": f"IA indisponível: {e}"}

    return {"answer": analysis.analyze_question(question, req.campaigns), "source": "local"}


# Frontend estatico na raiz (declarado por ultimo para nao capturar /api/*).
if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
