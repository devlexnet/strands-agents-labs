# Strands Agents Labs

Hands-on labs for the Strands Agents blog series. Every lab exists in both Python and TypeScript, so you can follow along in the language you prefer.

```
labs/
├── python/
│   └── 01-hello-agent/
└── typescript/
    └── 01-hello-agent/
```

## Prerequisites

| | Python | TypeScript |
|---|---|---|
| Runtime | Python 3.10+ | Node.js 20+ |
| Package manager | `pip` | `npm` |

Strands Agents uses Amazon Bedrock as its default model provider. To run an agent without any extra configuration you need AWS credentials with model access enabled in the Bedrock console. Other providers (Ollama, Anthropic API, OpenAI) are covered in the labs and in the sections below.

## Install Strands Agents

### Python

Create and activate a virtual environment, then install the SDK:

```bash
cd labs/python/01-hello-agent

python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate

pip install strands-agents
```

Optional extras:

```bash
# Model providers beyond Amazon Bedrock
pip install 'strands-agents[ollama]'      # local models
pip install 'strands-agents[anthropic]'   # Anthropic API
pip install 'strands-agents[openai]'      # OpenAI API
pip install 'strands-agents[all]'         # all of the above
```

Or install everything the lab needs from its requirements file:

```bash
pip install -r requirements.txt
```

Run the lab:

```bash
python main.py                              # uses the default prompt
python main.py "Explain agents like I'm five"  # or pass your own
```

### TypeScript

Make sure `node --version` reports v20 or later, then install the SDK:

```bash
cd labs/typescript/01-hello-agent

npm install @strands-agents/sdk
```

To get a type-checked project with a runner, as in the lab:

```bash
npm install                                  # installs everything from package.json
npm install -D typescript tsx @types/node    # only needed if starting a new project from scratch
```

Run the lab:

```bash
npm start                                   # uses the default prompt
npm start -- "Explain agents like I'm five"    # or pass your own
```

## Model providers and credentials

| Provider | Python install | TypeScript | Auth |
|---|---|---|---|
| Amazon Bedrock (default) | `pip install strands-agents` | `npm install @strands-agents/sdk` | AWS credentials (`aws configure`, env vars, IAM role) or `AWS_BEARER_TOKEN_BEDROCK` |
| Ollama (local) | `pip install 'strands-agents[ollama]'` | see the SDK docs | None, runs on your machine |
| Anthropic API | `pip install 'strands-agents[anthropic]'` | see the SDK docs | `ANTHROPIC_API_KEY` |

Make sure model access is enabled for your account and region in the Bedrock console before running a lab against Bedrock.

## Shortcuts

From the repository root, pick a lab with `LAB` (defaults to `01-hello-agent`):

```bash
make run-python LAB=02-weather-tool       # create the venv, install and run
make run-typescript LAB=02-weather-tool   # npm install and run
```

## Labs

| # | Lab | Python | TypeScript |
|---|---|---|---|
| 01 | Hello agent: the simplest possible agent | [python](labs/python/01-hello-agent) | [typescript](labs/typescript/01-hello-agent) |
| 02 | Weather tool: give the agent a tool that calls the free Open-Meteo API | [python](labs/python/02-weather-tool) | [typescript](labs/typescript/02-weather-tool) |
| 03 | Forecast tool: a second tool, and how the agent picks between tools | [python](labs/python/03-forecast-tool) | [typescript](labs/typescript/03-forecast-tool) |
| 04 | Session memory: save the conversation between runs so the agent remembers it | [python](labs/python/04-session-memory) | [typescript](labs/typescript/04-session-memory) |
| 05 | Separate sessions: one session per trip, and what a session doesn't know | [python](labs/python/05-separate-sessions) | [typescript](labs/typescript/05-separate-sessions) |
| 06 | Shared memory: a memory store that all sessions share | [python](labs/python/06-shared-memory) | [typescript](labs/typescript/06-shared-memory) |
| 07 | Today tool: a tool that tells the agent today's date | [python](labs/python/07-today-tool) | [typescript](labs/typescript/07-today-tool) |
| 08 | System prompt: today's date in the system prompt | [python](labs/python/08-system-prompt) | [typescript](labs/typescript/08-system-prompt) |
| 09 | Context injector: today's date added to every model call | [python](labs/python/09-context-injector) | [typescript](labs/typescript/09-context-injector) |
| 10 | Hooks: print every tool call before and after it runs | [python](labs/python/10-tool-hooks) | [typescript](labs/typescript/10-tool-hooks) |
| 11 | Hooks and interrupts: approve what the agent saves to memory | [python](labs/python/11-approve-memory) | [typescript](labs/typescript/11-approve-memory) |
| 12 | Structured output: a typed trip plan | [python](labs/python/12-trip-plan) | [typescript](labs/typescript/12-trip-plan) |
| 13 | Structured output with checks: no forecast for days the forecast doesn't reach | [python](labs/python/13-validated-trip-plan) | [typescript](labs/typescript/13-validated-trip-plan) |
| 14 | Evals: score the trip plan with code and a judge | [python](labs/python/14-eval-trip-plan) | [typescript](labs/typescript/14-eval-trip-plan) |
| 15 | MCP: a travel server of our own, with flight and hotel prices from Google through SerpApi | [python](labs/python/15-flight-search-mcp) | [typescript](labs/typescript/15-flight-search-mcp) |
| 16 | Skills: a city guide and an airport transfer, loaded when needed | [python](labs/python/16-city-guide-skills) | [typescript](labs/typescript/16-city-guide-skills) |
| 17 | Multi-agent: flight, hotel and guide agents in a graph, and a planner | [python](labs/python/17-trip-planner-agents) | [typescript](labs/typescript/17-trip-planner-agents) |
| 18 | Decisions and routing: who handles a request, and on which model | [python](labs/python/18-routing-decider) | [typescript](labs/typescript/18-routing-decider) |
| 19 | Interventions: a budget, a human approval and prices with a source | [python](labs/python/19-steering-budget) | [typescript](labs/typescript/19-steering-budget) |
| 20 | Sessions and state: one trip file that grows over many runs, with the weather it has | [python](labs/python/20-trip-file) | [typescript](labs/typescript/20-trip-file) |
| 21 | Sandbox: the agent writes the travel document in Docker | [python](labs/python/21-travel-document-sandbox) | [typescript](labs/typescript/21-travel-document-sandbox) |
| 22 | Tracing: the cost of every model call, and a design for Lambda, DynamoDB and S3 in CDK | [python](labs/python/22-deploy-observability) | [typescript](labs/typescript/22-deploy-observability) |
| 23 | Human in the loop: a web app where the planner offers and you pick and book, deployed with CDK | [python](labs/python/23-trip-web) | |
| 24 | Two ways to run it: the same agent on Lambda and on AgentCore Runtime, both in CDK, and what each costs | [python](labs/python/24-agentcore-vs-lambda) | [typescript](labs/typescript/24-agentcore-vs-lambda) |

## Resources

- [Strands Agents documentation](https://strandsagents.com)
- [Python SDK](https://github.com/strands-agents/sdk-python)
- [TypeScript SDK](https://github.com/strands-agents/sdk-typescript)
