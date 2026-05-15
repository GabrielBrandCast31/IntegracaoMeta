"""API FastAPI do Dashboard Meta Ads.

Endpoints:
  POST /api/dashboard  -> busca campanhas + insights no Meta e devolve dados tratados
  POST /api/analyze    -> responde perguntas de analise (Claude API, com fallback local)
  GET  /api/health     -> status do servico

Tambem serve o frontend estatico (pasta ../frontend) na raiz.
"""

import os
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import ai_analysis
import analysis
import meta_client

load_dotenv()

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


# ----------------------------- modelos de request -----------------------------

class DashboardRequest(BaseModel):
    access_token: str
    account_id: str
    date_preset: str = "last_30d"


class AnalyzeRequest(BaseModel):
    question: str
    campaigns: list[dict]
    currency: str = "BRL"


# -------------------------------- endpoints -----------------------------------

@app.get("/api/health")
async def health():
    return {"status": "ok", "ai_enabled": ai_analysis.is_available(), "meta_api": API_VERSION}


@app.post("/api/dashboard")
async def get_dashboard(req: DashboardRequest):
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


@app.post("/api/analyze")
async def analyze(req: AnalyzeRequest):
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
