# expect parse_args: cyc=6 cog=9 nest=3 sloc=13 params=2
def parse_args(argv, strict=False):
    opts = {}
    for arg in argv:
        if arg.startswith("--"):
            key, _, value = arg[2:].partition("=")
            if not value and strict:
                raise ValueError(key)
            opts[key] = value
        elif arg == "-":
            opts["stdin"] = True
        else:
            opts.setdefault("files", []).append(arg)
    return opts


class Store:
    # expect Store.get: cyc=3 cog=2 nest=1 sloc=7 params=1
    def get(self, key):
        try:
            return self.data[key]
        except KeyError:
            return None
        except TypeError:
            return None

    # expect Store.evens: cyc=3 cog=0 nest=0 sloc=2 params=1
    def evens(self, limit):
        return [n for n in range(limit) if n % 2 == 0]


# expect classify: cyc=4 cog=1 nest=1 sloc=10 params=1
def classify(code):
    match code:
        case 200:
            return "ok"
        case 404:
            return "missing"
        case 500:
            return "error"
        case _:
            return "unknown"


# expect (top level): cyc=2 cog=1 nest=1 sloc=3 params=0
if __name__ == "__main__":
    print(parse_args([]))
