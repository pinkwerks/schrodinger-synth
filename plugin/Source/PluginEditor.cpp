#include "PluginEditor.h"
#include "Help.h"

#include <algorithm>
#include <cmath>

namespace {

const juce::Colour kBackground{0xff12161c};
const juce::Colour kPlotBackground{0xff0a0d11};
const juce::Colour kPotential{0xff8a8f98};
const juce::Colour kRe{0xff4fc3f7};
const juce::Colour kIm{0xffffa04d};
const juce::Colour kProb{0xfff2f2f2};
const juce::Colour kProbe{0xffe85d75};

constexpr int kKnobWidth = 74;
constexpr int kChoiceWidth = 116;
constexpr int kGroupPad = 10;
constexpr int kWaterfallHeight = 180;
constexpr int kWaterfallGap = 4;
constexpr int kRowHeight = 136;
constexpr int kLfoRowHeight = 104;
constexpr int kLfoBlockHeight = 2 * kLfoRowHeight + 30;   // two LFO rows in one frame
constexpr int kLfoExtraHeight = kLfoBlockHeight - kRowHeight;  // editor growth for LFO 2

juce::FontOptions monoFont(float height) {
    return juce::FontOptions(juce::Font::getDefaultMonospacedFontName(), height, juce::Font::plain);
}

}  // namespace

//==============================================================================
WavefunctionView::WavefunctionView(SchrodingerAudioProcessor& p) : processor_(p) {
    setOpaque(true);
    startTimerHz(60);
}

void WavefunctionView::timerCallback() {
    if (!processor_.fetchSnapshot(snap_)) return;
    haveSnap_ = true;
    if (onSnapshot) onSnapshot(snap_);

    const int n = juce::jlimit(0, qs::kMaxGrid, snap_.n);
    float peakAmp = 0.0f, peakProb = 0.0f;
    for (int i = 0; i < n; ++i) {
        const auto k = static_cast<size_t>(i);
        peakAmp = std::max({peakAmp, std::abs(snap_.re[k]), std::abs(snap_.im[k])});
        peakProb = std::max(peakProb, snap_.prob[k]);
    }
    // Peak-hold with a slow decay keeps the scale steady while the packet breathes.
    ampScale_ = std::max(peakAmp, ampScale_ * 0.985f);
    probScale_ = std::max(peakProb, probScale_ * 0.985f);
    repaint();
}

void WavefunctionView::paint(juce::Graphics& g) {
    g.fillAll(kBackground);
    auto area = getLocalBounds().toFloat().reduced(kOuterMargin);
    auto readout = area.removeFromTop(18.0f);
    auto plot = area;
    g.setColour(kPlotBackground);
    g.fillRoundedRectangle(plot, 4.0f);

    const int n = haveSnap_ ? juce::jlimit(0, qs::kMaxGrid, snap_.n) : 0;
    if (n < 2 || !(snap_.xMax > snap_.xMin)) {
        g.setColour(juce::Colours::grey);
        g.setFont(juce::FontOptions(15.0f));
        g.drawText("Play a note", plot, juce::Justification::centred);
        return;
    }

    plot = plot.reduced(kPlotPadding);
    const float left = plot.getX(), right = plot.getRight();
    const float top = plot.getY(), bottom = plot.getBottom(), h = plot.getHeight();
    const double xMin = snap_.xMin, xMax = snap_.xMax;
    auto xToPx = [&](double x) {
        return left + static_cast<float>((x - xMin) / (xMax - xMin)) * (right - left);
    };
    auto iToPx = [&](int i) {
        return left + static_cast<float>(i) / static_cast<float>(n - 1) * (right - left);
    };

    // V(x), clipped to vDisplayMax, filled up from the bottom.
    {
        const float vMax = snap_.vDisplayMax > 0.0 ? static_cast<float>(snap_.vDisplayMax) : 1.0f;
        juce::Path v;
        v.startNewSubPath(left, bottom);
        for (int i = 0; i < n; ++i) {
            const float t = juce::jlimit(0.0f, 1.0f, snap_.v[static_cast<size_t>(i)] / vMax);
            v.lineTo(iToPx(i), bottom - t * h);
        }
        v.lineTo(right, bottom);
        v.closeSubPath();
        g.setColour(kPotential.withAlpha(0.35f));
        g.fillPath(v);
    }

    // Readout region: the probe point, or the scanned band.
    g.saveState();
    g.reduceClipRegion(plot.toNearestInt());
    if (processor_.currentParams().mapping == qs::Mapping::Probe) {
        const float px = xToPx(snap_.probeX);
        g.setColour(kProbe);
        g.drawLine(px, top, px, bottom, 1.5f);
    } else {
        const float x0 = xToPx(std::min(snap_.scanLo, snap_.scanHi));
        const float x1 = xToPx(std::max(snap_.scanLo, snap_.scanHi));
        g.setColour(kProbe.withAlpha(0.13f));
        g.fillRect(juce::Rectangle<float>(x0, top, std::max(1.0f, x1 - x0), h));
        g.setColour(kProbe.withAlpha(0.5f));
        g.drawLine(x0, top, x0, bottom, 1.0f);
        g.drawLine(x1, top, x1, bottom, 1.0f);
    }

    // psi: Re and Im oscillate about a baseline; |psi|^2 rises from it.
    const float y0 = top + 0.62f * h;
    const float ampH = 0.34f * h, probH = 0.58f * h;
    const float amp = std::max(ampScale_, 1.0e-9f);
    const float prob = std::max(probScale_, 1.0e-12f);

    g.setColour(juce::Colours::white.withAlpha(0.12f));
    g.drawHorizontalLine(static_cast<int>(y0), left, right);

    juce::Path re, im, pr;
    for (int i = 0; i < n; ++i) {
        const auto k = static_cast<size_t>(i);
        const float x = iToPx(i);
        const float yr = y0 - snap_.re[k] / amp * ampH;
        const float yi = y0 - snap_.im[k] / amp * ampH;
        const float yp = y0 - snap_.prob[k] / prob * probH;
        if (i == 0) {
            re.startNewSubPath(x, yr);
            im.startNewSubPath(x, yi);
            pr.startNewSubPath(x, yp);
        } else {
            re.lineTo(x, yr);
            im.lineTo(x, yi);
            pr.lineTo(x, yp);
        }
    }
    g.setColour(kRe.withAlpha(0.9f));
    g.strokePath(re, juce::PathStrokeType(1.0f));
    g.setColour(kIm.withAlpha(0.9f));
    g.strokePath(im, juce::PathStrokeType(1.0f));
    g.setColour(kProb);
    g.strokePath(pr, juce::PathStrokeType(2.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    g.restoreState();

    // Axis ends.
    g.setColour(juce::Colours::grey);
    g.setFont(monoFont(11.0f));
    g.drawText(juce::String(xMin, 1), juce::Rectangle<float>(left + 2, bottom - 14, 60, 14),
               juce::Justification::left);
    g.drawText(juce::String(xMax, 1), juce::Rectangle<float>(right - 62, bottom - 14, 60, 14),
               juce::Justification::right);

    // Numeric readout and legend.
    const juce::String text = juce::String("t ") + juce::String(snap_.time, 2)
                            + "   norm " + juce::String(snap_.norm, 6)
                            + "   E " + juce::String(snap_.energy, 4)
                            + "   substeps " + juce::String(snap_.substeps)
                            + "   eRef " + juce::String(snap_.eRef, 4)
                            + (snap_.active ? "   [sounding]" : "   [idle]");
    g.setFont(monoFont(12.5f));
    g.setColour(juce::Colours::lightgrey);
    g.drawText(text, readout, juce::Justification::centredLeft);

    auto legend = readout.removeFromRight(230.0f);
    auto item = [&](const char* name, juce::Colour c) {
        auto r = legend.removeFromLeft(57.0f);
        g.setColour(c);
        g.fillRect(r.removeFromLeft(10.0f).withSizeKeepingCentre(10.0f, 3.0f));
        g.setColour(juce::Colours::lightgrey);
        g.drawText(name, r.withTrimmedLeft(3.0f), juce::Justification::centredLeft);
    };
    item("V", kPotential);
    item("Re", kRe);
    item("Im", kIm);
    item("|psi|2", kProb);
}

//==============================================================================
ParamKnob::ParamKnob(juce::AudioProcessorValueTreeState& s, const juce::String& paramID,
                     const juce::String& labelText)
    : attachment_(s, paramID, slider_) {
    label_.setText(labelText.isNotEmpty() ? labelText : s.getParameter(paramID)->getName(32),
                   juce::dontSendNotification);
    label_.setJustificationType(juce::Justification::centred);
    label_.setFont(juce::FontOptions(12.5f));
    addAndMakeVisible(label_);

    slider_.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider_.setTextBoxStyle(juce::Slider::TextBoxBelow, false, kKnobWidth - 8, 16);
    addAndMakeVisible(slider_);
    {
        const auto help = qsp::helpFor(paramID);
        label_.setTooltip(help);
        slider_.setTooltip(help);
    }
}

void ParamKnob::resized() {
    auto b = getLocalBounds();
    label_.setBounds(b.removeFromTop(16));
    slider_.setBounds(b);
}

ParamChoice::ParamChoice(juce::AudioProcessorValueTreeState& s, const juce::String& paramID,
                         const juce::String& labelText) {
    auto* param = s.getParameter(paramID);
    label_.setText(labelText.isNotEmpty() ? labelText : param->getName(32), juce::dontSendNotification);
    label_.setFont(juce::FontOptions(12.5f));
    addAndMakeVisible(label_);

    if (auto* choice = dynamic_cast<juce::AudioParameterChoice*>(param))
        box_.addItemList(choice->choices, 1);
    addAndMakeVisible(box_);
    {
        const auto help = qsp::helpFor(paramID);
        label_.setTooltip(help);
        box_.setTooltip(help);
    }
    attachment_ = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(s, paramID, box_);
}

void ParamChoice::resized() {
    auto b = getLocalBounds();
    label_.setBounds(b.removeFromTop(16));
    box_.setBounds(b.removeFromTop(24));
}

//==============================================================================
LfoRow::LfoRow(juce::AudioProcessorValueTreeState& s, const juce::String& title, const char* targetID,
               const char* amountID, const char* syncID, const char* rateID, const char* ratioID)
    : target_(s, targetID, "Target"),
      amount_(s, amountID, "Amount"),
      syncAttachment_(s, syncID, sync_),
      rate_(s, rateID, "Rate (Hz)"),
      ratio_(s, ratioID, "Ratio to note") {
    title_.setText(title, juce::dontSendNotification);
    title_.setFont(juce::FontOptions(14.0f, juce::Font::bold));
    title_.setJustificationType(juce::Justification::centred);
    sync_.setButtonText("Sync");
    sync_.setTooltip(qsp::helpFor(syncID));
    sync_.onStateChange = [this] { updateDimming(); };
    for (juce::Component* c : {static_cast<juce::Component*>(&title_), static_cast<juce::Component*>(&target_),
                               static_cast<juce::Component*>(&amount_), static_cast<juce::Component*>(&sync_),
                               static_cast<juce::Component*>(&rate_), static_cast<juce::Component*>(&ratio_)})
        addAndMakeVisible(c);
    updateDimming();
}

void LfoRow::updateDimming() {
    const bool synced = sync_.getToggleState();
    rate_.setAlpha(synced ? 0.3f : 1.0f);
    ratio_.setAlpha(synced ? 1.0f : 0.3f);
}

void LfoRow::resized() {
    auto b = getLocalBounds();
    title_.setBounds(b.removeFromLeft(48));
    auto centred = [](juce::Rectangle<int> r, int h) { return r.withSizeKeepingCentre(r.getWidth(), h); };
    target_.setBounds(centred(b.removeFromLeft(kChoiceWidth), 42).reduced(2, 0));
    b.removeFromLeft(4);
    amount_.setBounds(b.removeFromLeft(kKnobWidth).reduced(2, 0));
    b.removeFromLeft(6);
    sync_.setBounds(centred(b.removeFromLeft(64), 24));
    rate_.setBounds(b.removeFromLeft(kKnobWidth).reduced(2, 0));
    b.removeFromLeft(4);
    ratio_.setBounds(centred(b.removeFromLeft(kChoiceWidth - 10), 42).reduced(2, 0));
}

//==============================================================================
SchrodingerAudioProcessorEditor::SchrodingerAudioProcessorEditor(SchrodingerAudioProcessor& p)
    : AudioProcessorEditor(&p),
      processor_(p),
      view_(p),
      voices_(p.apvts, qsp::id::voices),
      keyboard_(p.keyboardState, juce::MidiKeyboardComponent::horizontalKeyboard) {
    namespace id = qsp::id;
    addAndMakeVisible(view_);
    addAndMakeVisible(waterfall_);
    view_.onSnapshot = [this](const qs::Snapshot& s) { waterfall_.pushSnapshot(s); };

    addGroup("Potential", {id::potential}, {id::mass, id::depth, id::width, id::boxWidth, id::anharmonic, id::field, id::lean, id::leak});
    addGroup("Packet", {}, {id::packetPos, id::momentum, id::packetWidth});
    addGroup("Readout", {id::mapping, id::output}, {id::probePos, id::scanSpeed});
    addGroup("Output / Envelope", {}, {id::gain, id::attack, id::decay, id::sustain, id::release});

    lfoFrame_ = std::make_unique<juce::GroupComponent>(juce::String(), "LFO");
    addAndMakeVisible(*lfoFrame_);
    lfo1_ = std::make_unique<LfoRow>(processor_.apvts, "1", id::lfoTarget, id::lfoAmount, id::lfoSync,
                                     id::lfoRate, id::lfoRatio);
    lfo2_ = std::make_unique<LfoRow>(processor_.apvts, "2", id::lfo2Target, id::lfo2Amount, id::lfo2Sync,
                                     id::lfo2Rate, id::lfo2Ratio);
    addAndMakeVisible(*lfo1_);
    addAndMakeVisible(*lfo2_);

    const auto& names = SchrodingerAudioProcessor::presetNames();
    for (int i = 0; i < names.size(); ++i) {
        auto* b = presetButtons_.add(new juce::TextButton(names[i]));
        b->setTooltip("Load the " + names[i] + " potential with a packet set up for it. "
                      "LFOs, gain and the envelope stay as they are.");
        b->onClick = [this, i] { processor_.applyPreset(i); };
        addAndMakeVisible(b);
    }
    {
        auto* b = presetButtons_.add(new juce::TextButton(juce::String::fromUTF8("\xf0\x9f\x8e\xb2 Random")));
        b->setTooltip("Roll random but playable settings for every parameter: leak, LFO depth, gain and the "
                      "envelope stay in ranges that never go silent or take seconds to start");
        b->onClick = [this] { processor_.randomize(); };
        addAndMakeVisible(b);
    }

    addAndMakeVisible(voices_);

    keyboard_.setAvailableRange(21, 108);
    keyboard_.setLowestVisibleKey(36);
    addAndMakeVisible(keyboard_);

    setResizable(true, true);
    constexpr int extra = kWaterfallHeight + kWaterfallGap + kLfoExtraHeight;
    setResizeLimits(860, 640 + extra, 1800, 1600);
    setSize(1000, 730 + extra);
    updateVisibility();
    startTimerHz(10);
}

SchrodingerAudioProcessorEditor::~SchrodingerAudioProcessorEditor() { stopTimer(); }

namespace {
// Mirrors web/params.js SHOWN_WHEN. Potential: 0 Harmonic .. 3 Barrier box; mapping: 0 Probe, 1 Scan.
bool shownFor(const juce::String& id, int potential, int mapping) {
    if (id == qsp::id::depth || id == qsp::id::width) return potential != 0;
    if (id == qsp::id::boxWidth) return potential == 3;
    if (id == qsp::id::probePos) return mapping == 0;
    if (id == qsp::id::scanSpeed) return mapping == 1;
    return true;
}
}  // namespace

void SchrodingerAudioProcessorEditor::timerCallback() { updateVisibility(); }

void SchrodingerAudioProcessorEditor::updateVisibility() {
    const int potential = juce::roundToInt(processor_.apvts.getRawParameterValue(qsp::id::potential)->load());
    const int mapping = juce::roundToInt(processor_.apvts.getRawParameterValue(qsp::id::mapping)->load());
    if (potential == shownPotential_ && mapping == shownMapping_) return;
    shownPotential_ = potential;
    shownMapping_ = mapping;
    for (auto& g : groups_)
        for (size_t i = 0; i < g.controls.size(); ++i)
            g.controls[i]->setVisible(shownFor(g.ids[i], potential, mapping));
    // LFO targets follow the same rules, except Depth and Width, which still squeeze
    // and stretch the harmonic well's curvature when modulated.
    for (int t = 0; t < qsp::lfoTargetChoices().size(); ++t) {
        const auto target = static_cast<qs::LfoTarget>(t);
        const bool on = target == qs::LfoTarget::BoxWidth ? potential == 3
                      : target == qs::LfoTarget::ProbePos ? mapping == 0
                      : target == qs::LfoTarget::ScanSpeed ? mapping == 1
                      : true;
        lfo1_->setTargetEnabled(t, on);
        lfo2_->setTargetEnabled(t, on);
    }
    resized();
}

void SchrodingerAudioProcessorEditor::addGroup(const juce::String& title,
                                               std::initializer_list<const char*> choiceIDs,
                                               std::initializer_list<const char*> knobIDs) {
    Group g;
    g.frame = std::make_unique<juce::GroupComponent>(juce::String(), title);
    addAndMakeVisible(*g.frame);
    for (auto* cid : choiceIDs) {
        g.controls.push_back(std::make_unique<ParamChoice>(processor_.apvts, cid));
        g.ids.push_back(cid);
        addAndMakeVisible(*g.controls.back());
    }
    for (auto* kid : knobIDs) {
        g.controls.push_back(std::make_unique<ParamKnob>(processor_.apvts, kid));
        g.ids.push_back(kid);
        addAndMakeVisible(*g.controls.back());
    }
    groups_.push_back(std::move(g));
}

void SchrodingerAudioProcessorEditor::layoutGroup(Group& g, juce::Rectangle<int> area) {
    g.frame->setBounds(area);
    auto inner = area.reduced(kGroupPad).withTrimmedTop(8);

    std::vector<juce::Component*> choices, knobs;
    for (auto& c : g.controls)
        if (c->isVisible())
            (dynamic_cast<ParamChoice*>(c.get()) != nullptr ? choices : knobs).push_back(c.get());

    if (!choices.empty()) {
        auto col = inner.removeFromLeft(kChoiceWidth);
        const int cellH = std::min(46, col.getHeight() / static_cast<int>(choices.size()));
        for (auto* c : choices) c->setBounds(col.removeFromTop(cellH).reduced(2, 1));
        inner.removeFromLeft(4);
    }
    if (!knobs.empty()) {
        const int w = inner.getWidth() / static_cast<int>(knobs.size());
        for (auto* k : knobs) k->setBounds(inner.removeFromLeft(w).reduced(2, 0));
    }
}

void SchrodingerAudioProcessorEditor::paint(juce::Graphics& g) {
    g.fillAll(kBackground);
}

void SchrodingerAudioProcessorEditor::resized() {
    auto b = getLocalBounds().reduced(6);

    keyboard_.setBounds(b.removeFromBottom(72));
    b.removeFromBottom(6);

    auto row2 = b.removeFromBottom(kLfoBlockHeight);
    b.removeFromBottom(4);
    auto row1 = b.removeFromBottom(kRowHeight);
    b.removeFromBottom(4);
    auto waterfallRow = b.removeFromBottom(kWaterfallHeight);
    b.removeFromBottom(kWaterfallGap);
    view_.setBounds(b);
    // Same horizontal extent as the plot's data area, so x lines up column for column.
    waterfall_.setBounds(waterfallRow.reduced(WavefunctionView::kDataInsetX, 0));

    // Each group gets width in proportion to its natural size.
    auto natural = [](const Group& g) {
        int w = 2 * kGroupPad;
        bool hasChoice = false;
        for (auto& c : g.controls) {
            if (!c->isVisible()) continue;
            if (dynamic_cast<ParamChoice*>(c.get()) != nullptr)
                hasChoice = true;
            else
                w += kKnobWidth;
        }
        return w + (hasChoice ? kChoiceWidth + 4 : 0);
    };
    auto layoutRow = [&](juce::Rectangle<int> row, std::initializer_list<size_t> idx) {
        int total = 0;
        for (auto i : idx) total += natural(groups_[i]);
        const int avail = row.getWidth() - 6 * static_cast<int>(idx.size() - 1);
        size_t k = 0;
        for (auto i : idx) {
            const bool last = ++k == idx.size();
            const int w = last ? row.getWidth() : avail * natural(groups_[i]) / std::max(1, total);
            layoutGroup(groups_[i], row.removeFromLeft(w));
            row.removeFromLeft(6);
        }
    };

    layoutRow(row1, {0, 1, 2});

    // Row 2: the LFO frame (two rows) on the left; Output/Envelope above the
    // preset buttons on the right.
    constexpr int lfoWidth = 2 * kGroupPad + 48 + kChoiceWidth + 4 + kKnobWidth + 6 + 64 + kKnobWidth + 4
                             + (kChoiceWidth - 10);
    auto lfoArea = row2.removeFromLeft(std::min(lfoWidth, row2.getWidth() / 2 + 40));
    row2.removeFromLeft(6);
    lfoFrame_->setBounds(lfoArea);
    auto lfoInner = lfoArea.reduced(kGroupPad).withTrimmedTop(8);
    lfo1_->setBounds(lfoInner.removeFromTop(lfoInner.getHeight() / 2));
    lfo2_->setBounds(lfoInner);

    layoutGroup(groups_[3], row2.removeFromTop(kRowHeight));
    row2.removeFromTop(4);

    // The preset buttons, then the Voices choice, in a grid of three columns.
    auto presets = row2.reduced(4, 4);
    const int cells = presetButtons_.size() + 1;
    const int cols = 3, rows = (cells + cols - 1) / cols;
    const int bh = presets.getHeight() / std::max(1, rows), bw = presets.getWidth() / cols;
    auto cell = [&](int i) {
        return juce::Rectangle<int>(presets.getX() + (i % cols) * bw, presets.getY() + (i / cols) * bh, bw, bh);
    };
    for (int i = 0; i < presetButtons_.size(); ++i) presetButtons_[i]->setBounds(cell(i).reduced(3, 2));
    // ParamChoice is a 16 px label over a 24 px box.
    const auto voicesCell = cell(presetButtons_.size()).reduced(3, 0);
    voices_.setBounds(voicesCell.withSizeKeepingCentre(voicesCell.getWidth(), std::min(40, voicesCell.getHeight())));
}
