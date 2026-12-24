"""The agent on AgentCore Runtime. The app answers POST /invocations and GET /ping on port 8080.

AgentCore gives each session its own microVM, and passes the session id in a header. The app reads it from the context.
"""

from bedrock_agentcore.runtime import BedrockAgentCoreApp

from agent import run_turn

app = BedrockAgentCoreApp()


@app.entrypoint
def invoke(payload, context):
    # Locally there's no header unless you send one, so the payload can name the session too.
    session_id = context.session_id or payload.get("session_id") or "local-trip"
    return run_turn(session_id, payload["prompt"])


if __name__ == "__main__":
    app.run()
