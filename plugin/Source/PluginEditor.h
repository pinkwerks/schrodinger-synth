#pragma once

#include <juce_audio_utils/juce_audio_utils.h>

#include <functional>
#include <memory>
#include <vector>

#include "PluginProcessor.h"
#include "WaterfallComponent.h"

// Draws the latest engine snapshot: V(x), Re/Im psi, |psi|^2, the probe or scan
// region and a numeric readout. Polls the processor's triple buffer on a timer.
class WavefunctionView final : public juce::Component, private juce::Timer {
public:
    explicit WavefunctionView(SchrodingerAudioProcessor& p);
    void paint(juce::Graphics&) override;

    // Horizontal inset of the data area (where x = xMin .. xMax is drawn) from
    // this component's edges: the outer margin plus the plot's inner padding.
    static constexpr float kOuterMargin = 6.0f;
    static constexpr float kPlotPadding = 4.0f;
    static constexpr int kDataInsetX = static_cast<int>(kOuterMargin + kPlotPadding);

    // Called on the message thread with each fresh snapshot.
    std::function<void(const qs::Snapshot&)> onSnapshot;

private:
    void timerCallback() override;

    SchrodingerAudioProcessor& processor_;
    qs::Snapshot snap_;
    bool haveSnap_ = false;
    float ampScale_ = 0.0f;  // decaying peak |psi| for auto-scaling
    float probScale_ = 0.0f;
};

// A labelled rotary slider bound to one parameter.
class ParamKnob final : public juce::Component {
public:
    ParamKnob(juce::AudioProcessorValueTreeState& s, const juce::String& paramID,
              const juce::String& labelText = {});
    void resized() override;

private:
    juce::Label label_;
    juce::Slider slider_;
    juce::AudioProcessorValueTreeState::SliderAttachment attachment_;  // after slider_
};

// A labelled combo box bound to one choice parameter.
class ParamChoice final : public juce::Component {
public:
    ParamChoice(juce::AudioProcessorValueTreeState& s, const juce::String& paramID,
                const juce::String& labelText = {});
    void resized() override;
    // Grey out a choice (index from 0) that does nothing in the current mode.
    void setChoiceEnabled(int index, bool enabled) { box_.setItemEnabled(index + 1, enabled); }

private:
    juce::Label label_;
    juce::ComboBox box_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> attachment_;
};

// One LFO: target, amount, Sync toggle, Hz rate and note-ratio. Whichever of rate
// and ratio is not in effect is dimmed.
class LfoRow final : public juce::Component {
public:
    LfoRow(juce::AudioProcessorValueTreeState& s, const juce::String& title, const char* targetID,
           const char* amountID, const char* syncID, const char* rateID, const char* ratioID);
    void resized() override;
    // Grey out LFO targets that do nothing for this potential/mapping.
    void setTargetEnabled(int index, bool enabled) { target_.setChoiceEnabled(index, enabled); }

private:
    void updateDimming();

    juce::Label title_;
    ParamChoice target_;
    ParamKnob amount_;
    juce::ToggleButton sync_;
    juce::AudioProcessorValueTreeState::ButtonAttachment syncAttachment_;  // after sync_
    ParamKnob rate_;
    ParamChoice ratio_;
};

class SchrodingerAudioProcessorEditor final : public juce::AudioProcessorEditor, private juce::Timer {
public:
    explicit SchrodingerAudioProcessorEditor(SchrodingerAudioProcessor&);
    ~SchrodingerAudioProcessorEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;

    // What the slow timer does: shows the controls the current modes use and dims "Drive to".
    // Public for the headless layout test (plugin/render/qs_plugin_render.cpp).
    void syncToParameters();

private:
    struct Group {
        std::unique_ptr<juce::GroupComponent> frame;
        std::vector<std::unique_ptr<juce::Component>> controls;
        std::vector<juce::String> ids;  // parameter ID of each control, same order
    };

    // Knobs that only apply in some modes are hidden in the others (as web/params.js
    // SHOWN_WHEN): checked on a slow timer, since the host may change the mode.
    void timerCallback() override;
    void updateVisibility();
    void updateDriveDimming();
    int shownPotential_ = -1, shownMapping_ = -1, shownOutput_ = -1;
    juce::Component* driveStep_ = nullptr;  // the "Drive to" choice, dimmed when its level is out of reach

    void addGroup(const juce::String& title, std::initializer_list<const char*> choiceIDs,
                  std::initializer_list<const char*> knobIDs);
    void layoutGroup(Group& g, juce::Rectangle<int> area);

    SchrodingerAudioProcessor& processor_;
    WaterfallComponent waterfall_;  // declared before view_, whose callback feeds it
    WavefunctionView view_;
    std::vector<Group> groups_;
    std::unique_ptr<juce::GroupComponent> lfoFrame_;
    std::unique_ptr<LfoRow> lfo1_, lfo2_;
    juce::OwnedArray<juce::TextButton> presetButtons_;
    ParamChoice voices_;  // in the preset grid's last cell, beside the LFOs
    juce::MidiKeyboardComponent keyboard_;
    juce::TooltipWindow tooltips_{this, 500};  // shows each control's hover help (Help.h)

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(SchrodingerAudioProcessorEditor)
};
