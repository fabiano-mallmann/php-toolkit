<?php

namespace App\Tests;

use App\Sample;
use PHPUnit\Framework\TestCase;

class SampleTest extends TestCase
{
    public function testAddReturnsSum(): void
    {
        $sample = new Sample('demo', 5);
        $this->assertSame(7, $sample->add(2));
    }

    /**
     * @test
     */
    public function itHandlesVariadicItems(): void
    {
        $sample = new Sample('demo', 0);
        $this->assertSame([1, 2, 3], $sample->items(1, 2, 3));
    }

    private function helperNotATest(): void
    {
        // should NOT be discovered as a test
    }
}
