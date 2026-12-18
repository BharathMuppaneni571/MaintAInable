// expect Orders.total: cyc=6 cog=6 nest=2 sloc=13 params=1
class Orders {
    double total(List<Order> orders) {
        double sum = 0;
        for (Order o : orders) {
            if (o.isPaid() && !o.isRefunded()) {
                sum += o.amount();
            }
        }
        switch (region) {
            case EU -> sum *= 1.2;
            default -> sum *= 1.0;
        }
        return sum > 0 ? sum : 0;
    }
}
