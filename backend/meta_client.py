"""Cliente da Graph API do Meta (Marketing API).

Faz as chamadas para buscar campanhas e suas metricas (insights).
O access token nunca e armazenado - ele chega por requisicao e e usado na hora.
"""

# pyrefly: ignore [missing-import]
import httpx 

GRAPH = "https://graph.facebook.com"


class MetaAPIError(Exception):
    """Erro retornado pela Graph API do Meta (token invalido, permissao, etc.)."""


async def _request(client: httpx.AsyncClient, url: str, params: dict | None = None) -> dict:
    """Faz um GET e trata o envelope de erro padrao do Meta."""
    resp = await client.get(url, params=params)
    try:
        data = resp.json()
    except ValueError:
        raise MetaAPIError(f"Resposta invalida da API do Meta (HTTP {resp.status_code}).")

    if "error" in data:
        err = data["error"]
        msg = err.get("error_user_msg") or err.get("message") or "Erro desconhecido."
        raise MetaAPIError(msg)
    return data


async def _paged(client: httpx.AsyncClient, url: str, params: dict) -> list[dict]:
    """Percorre todas as paginas de um endpoint de lista."""
    items: list[dict] = []
    data = await _request(client, url, params)
    items.extend(data.get("data", []))

    next_url = data.get("paging", {}).get("next")
    guard = 0
    while next_url and guard < 50:
        data = await _request(client, next_url)
        items.extend(data.get("data", []))
        next_url = data.get("paging", {}).get("next")
        guard += 1
    return items


async def fetch_account(client, version, account_id, token) -> dict:
    """Dados basicos da conta de anuncios (nome, moeda)."""
    url = f"{GRAPH}/{version}/act_{account_id}"
    params = {"fields": "name,currency,account_status", "access_token": token}
    return await _request(client, url, params)


async def fetch_campaigns(client, version, account_id, token) -> list[dict]:
    """Lista todas as campanhas da conta com status e orcamento."""
    url = f"{GRAPH}/{version}/act_{account_id}/campaigns"
    params = {
        "fields": (
            "id,name,status,effective_status,objective,"
            "daily_budget,lifetime_budget,start_time,stop_time"
        ),
        "limit": 200,
        "access_token": token,
    }
    return await _paged(client, url, params)


async def fetch_campaign_insights(client, version, account_id, token, date_preset) -> list[dict]:
    """Metricas agregadas por campanha no periodo escolhido.

    Uma unica chamada a nivel de conta com level=campaign traz os insights
    de todas as campanhas que tiveram entrega no periodo.
    """
    url = f"{GRAPH}/{version}/act_{account_id}/insights"
    params = {
        "level": "campaign",
        "fields": (
            "campaign_id,spend,impressions,clicks,ctr,cpc,cpm,reach,frequency,"
            "actions,action_values,purchase_roas,cost_per_action_type"
        ),
        "date_preset": date_preset,
        "limit": 200,
        "access_token": token,
    }
    print(params)
    return await _paged(client, url, params)
