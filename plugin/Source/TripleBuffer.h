// Single-producer, single-consumer triple buffer. The producer always has a slot
// to write into and never waits; the consumer always reads the most recently
// published slot. One atomic int carries the hand-off: the index of the spare
// slot plus a "fresh" bit. No locks, no allocation after construction.
#pragma once

#include <array>
#include <atomic>
#include <cstddef>

namespace qsp {

template <typename T>
class TripleBuffer {
public:
    // Producer side.
    T& writeSlot() noexcept { return slots_[static_cast<std::size_t>(writeIdx_)]; }
    void publish() noexcept {
        writeIdx_ = spare_.exchange(writeIdx_ | kFresh, std::memory_order_acq_rel) & kIndexMask;
    }

    // Consumer side. Returns true when a new slot was published since the last call;
    // readSlot() then refers to it until the next successful update().
    bool update() noexcept {
        if ((spare_.load(std::memory_order_relaxed) & kFresh) == 0) return false;
        readIdx_ = spare_.exchange(readIdx_, std::memory_order_acq_rel) & kIndexMask;
        return true;
    }
    const T& readSlot() const noexcept { return slots_[static_cast<std::size_t>(readIdx_)]; }

private:
    static constexpr int kFresh = 4;
    static constexpr int kIndexMask = 3;

    std::array<T, 3> slots_{};
    int writeIdx_ = 0;              // producer-owned
    int readIdx_ = 1;               // consumer-owned
    std::atomic<int> spare_{2};     // shared
    static_assert(std::atomic<int>::is_always_lock_free);
};

}  // namespace qsp
