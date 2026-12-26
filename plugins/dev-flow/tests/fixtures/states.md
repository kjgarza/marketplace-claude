# State map

| Id | Surface | State | Touches | How to reach it | Proves it works | Not driven because |
|---|---|---|---|---|---|---|
| `home.smoke` | home | first load | `*` | open / | heading a \| b visible | |
| `cart.empty` | cart | empty | src/cart/, src/shared/ | open /cart | empty message | |
| `pay.live` | pay | real charge | src/pay/ | press Pay | receipt | paid: calls the real API |
| `old.row` | old | legacy | src/old/ | open /old | page renders | |
