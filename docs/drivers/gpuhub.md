# GPUhub

Driver name: `gpuhub` (beta). Reads the account balance and the containers of Elastic
Deployments through the [GPUhub API](https://docs.gpuhub.com/api-reference/api-authentication).
Read-only: nothing is created, started or stopped.

## Setup

Create a token in the GPUhub console under **Settings → Tokens** and paste it when you add the
connection: ComputeDeck keeps it in the system keychain and stores only a reference. On a server
without a keychain, choose **It is stored somewhere else** and name its place, such as
`env:GPUHUB_API_KEY` or `file:~/path`; the service must be able to read it.

## What is read

| Call | Used for |
|---|---|
| `POST /api/v1/dev/wallet/balance` | Balance, shown next to the source |
| `POST /api/v1/dev/deployment/list` | Elastic Deployments |
| `POST /api/v1/dev/deployment/container/list` | Containers: state, GPU model and count, price, region, SSH endpoint |

The token is sent as the bare `Authorization` header. The root password that the container
list includes is never read or stored.

## Limits

- The GPUhub API covers Elastic Deployment only. On-demand instances are not listed. An
  account without Elastic Deployment access can still show its balance; the instance list is
  marked unavailable. Refusals use a generic message because provider error text can echo
  credentials.
- `api.gpuhub.com` is not reachable from every network; the same API is then used through
  `www.gpuhub.com`.
- The [container-list reference](https://docs.gpuhub.com/api-reference/api-elastic-deployment#8-list-containers)
  describes `price` on the container object as a base price in USD × 1000
  (1600 means $1.60/hour), without specifying per GPU or per container.
  ComputeDeck treats `price / 1000` as the container's hourly price only when
  `gpu_num == 1`, where both interpretations agree. For multiple GPUs or an unknown
  GPU count, `hourly_cost` stays unknown: no cost-so-far or per-GPU-hour estimate is
  shown, and a running container appears in the summary's missing-price list.
  **Follow-up:** confirm the multi-GPU unit against a container listing and its console
  or billing price, or obtain an explicit statement from GPUhub, before using it.
- This slice leaves provider `started_at` unset; running-cost estimates use the labelled
  ComputeDeck observation window. No extra billing or lifecycle API calls are made.
