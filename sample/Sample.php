<?php

namespace App;

class Sample
{
    private int $count = 0;

    public function __construct(string $name, ?int $limit = 10)
    {
        $this->count = $limit;
    }

    public function add(int $amount, string $label = 'default'): int
    {
        $this->count += $amount;
        return $this->count;
    }

    public function items(...$values): array
    {
        return $values;
    }
}
