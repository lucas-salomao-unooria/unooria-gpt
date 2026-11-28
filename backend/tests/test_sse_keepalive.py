"""Keep-alive do stream SSE do chat (Cloudflare corta ~100 s sem bytes)."""

from __future__ import annotations

import asyncio

from app.routers.conversations import _with_sse_keepalive


async def _agente_lento():
    yield 'data: {"type": "tool_use"}\n\n'
    await asyncio.sleep(0.35)  # ferramenta muda (um Bash longo)
    yield 'data: {"type": "done"}\n\n'


def test_keepalive_durante_silencio_sem_perder_eventos():
    async def run():
        return [chunk async for chunk in _with_sse_keepalive(_agente_lento(), interval=0.1)]

    chunks = asyncio.run(run())
    assert chunks[0] == 'data: {"type": "tool_use"}\n\n'
    assert chunks[-1] == 'data: {"type": "done"}\n\n'
    keepalives = [c for c in chunks if c.startswith(":")]
    assert len(keepalives) >= 2
    # Só os dois eventos reais carregam dados: o keep-alive é comentário SSE.
    assert [c for c in chunks if c.startswith("data:")] == [chunks[0], chunks[-1]]


def test_sem_silencio_nao_manda_keepalive():
    async def rapido():
        for i in range(3):
            yield f"data: {i}\n\n"

    async def run():
        return [c async for c in _with_sse_keepalive(rapido(), interval=5)]

    assert asyncio.run(run()) == ["data: 0\n\n", "data: 1\n\n", "data: 2\n\n"]


def test_cliente_desconecta_fecha_o_agente():
    fechado = asyncio.Event()

    async def agente():
        try:
            yield "data: 1\n\n"
            await asyncio.sleep(10)
            yield "data: 2\n\n"
        finally:
            fechado.set()

    async def run():
        stream = _with_sse_keepalive(agente(), interval=0.05)
        assert await stream.__anext__() == "data: 1\n\n"
        assert (await stream.__anext__()).startswith(":")
        await stream.aclose()  # o navegador fechou a aba
        return fechado.is_set()

    assert asyncio.run(run()) is True
