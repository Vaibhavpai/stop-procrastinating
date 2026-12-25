import json
from datetime import datetime
from typing import TypedDict
from zoneinfo import ZoneInfo

from langgraph.graph import END, START, StateGraph

from app import db
from app.agent.tools import FUNCTIONS, SCHEMAS
from app.services import sarvam

PROMPT = """You help the user stop procrastinating. Now: {now}.
Reply in the same language and script as the user's latest message, including code-mixed speech.
Be short. Use tools for every task change; never claim a change you did not make.
After adding a task, give the steps and ask the user to start only the first one.
Look up task ids with list_tasks. Ask if a request is ambiguous."""


class State(TypedDict):
    user: str
    messages: list
    rounds: int


async def model(state: State):
    msg = await sarvam.chat(state["messages"], SCHEMAS)
    keep = {k: msg[k] for k in ("role", "content", "tool_calls") if msg.get(k) is not None}
    return {"messages": state["messages"] + [keep], "rounds": state["rounds"] + 1}


def tools(state: State):
    results = []
    for call in state["messages"][-1]["tool_calls"]:
        fn = call["function"]
        try:
            args = json.loads(fn.get("arguments") or "{}")
            args.pop("user", None)
            out = FUNCTIONS[fn["name"]](state["user"], **args)
        except Exception as e:
            out = {"error": str(e)}
        results.append({"role": "tool", "tool_call_id": call["id"],
                        "content": json.dumps(out, ensure_ascii=False)})
    return {"messages": state["messages"] + results}


def route(state: State):
    return "tools" if state["messages"][-1].get("tool_calls") and state["rounds"] < 5 else END


builder = StateGraph(State)
builder.add_node("model", model)
builder.add_node("tools", tools)
builder.add_edge(START, "model")
builder.add_conditional_edges("model", route)
builder.add_edge("tools", "model")
graph = builder.compile()


async def run(user: str, text: str) -> str:
    now = datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%A %Y-%m-%d %H:%M IST")
    messages = [{"role": "system", "content": PROMPT.format(now=now)},
                *db.recent_history(user), {"role": "user", "content": text}]
    state = await graph.ainvoke({"user": user, "messages": messages, "rounds": 0})
    reply = state["messages"][-1].get("content") or "Sorry, I got stuck. Try again?"
    db.add_history(user, "user", text)
    db.add_history(user, "assistant", reply)
    return reply
